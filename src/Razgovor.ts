/**
 * The one Durable Object: Petra, her memory, my vocabulary, the schedule and
 * the ChatGPT tokens, all in its SQLite. Effect-native (Alchemy) rather than
 * the Agents SDK: see docs/SPEC.md, "Runtime".
 *
 * Telegram updates are only enqueued by the webhook; the durable "inbox"
 * callback processes them one at a time, so a slow model call never makes
 * Telegram retry.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as AiError from "effect/ai/AiError";
import * as LanguageModel from "effect/ai/LanguageModel";
import * as Prompt from "effect/ai/Prompt";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import deck from "../seed/deck.json";
import { Credentials, refresh, TokenError } from "./chatgpt/oauth.ts";
import * as PlanModel from "./chatgpt/PlanModel.ts";
import { makeDb, type MessageRow, type Word } from "./db.ts";
import { parseCommand, isPaused, mayInitiate } from "./domain/pause.ts";
import { gradeQuiz } from "./domain/quiz.ts";
import { onInitiatedSent, onUserMessage, type Initiated } from "./domain/replyLog.ts";
import { selectTargets, type Target } from "./domain/targets.ts";
import { addDays, clampToWindow, localParts, planOpeners, zonedTime } from "./domain/time.ts";
import { applyUse, DAY, isDue } from "./domain/words.ts";
import * as P from "./prompts.ts";
import * as Tg from "./telegram.ts";

const HOUR = 60 * 60 * 1000;
const HISTORY = 30;
const SUMMARIZE_OVER = 40;
const BLOCK_AFTER_USAGE_LIMIT = 30 * 60 * 1000;
const QUIZ_CHANCE = 0.4;
const DECK_VERSION = `seed-${deck.length}`;

const BUTTONS: Tg.SendOptions["buttons"] = [
  [
    { text: "🇬🇧", callback_data: "tr" },
    { text: "💡", callback_data: "hint" },
    { text: "🐢", callback_data: "simple" },
  ],
];

interface Quiz {
  readonly wordId: number;
  readonly hr: string;
  readonly en: string;
}

export type Status = {
  readonly chatIdSet: boolean;
  readonly credentials: { readonly expiresAt: number; readonly scopes: ReadonlyArray<string> } | null;
  readonly authError: string | null;
  readonly blockedUntil: number | null;
  readonly consent: boolean;
  readonly pauseUntil: number | null;
  readonly plannedDate: string | null;
  readonly timeline: ReadonlyArray<{ readonly day: string; readonly event: string }>;
  readonly counts: { readonly words: number; readonly messages: number; readonly mistakes: number };
};

export class Razgovor extends Cloudflare.DurableObject<Razgovor>()(
  "Razgovor",
  Effect.gen(function* () {
    const migrations = yield* Cloudflare.SqlMigrations("./migrations");
    const { botToken, chatIdConfig, timeZone, modelName, appUrl, telegramApi } = yield* Config.all({
      botToken: Config.Redacted("TELEGRAM_BOT_TOKEN"),
      chatIdConfig: Config.option(Config.String("TELEGRAM_CHAT_ID")),
      timeZone: Config.String("TIMEZONE").pipe(Config.withDefault("Europe/Zagreb")),
      modelName: Config.String("MODEL").pipe(Config.withDefault(PlanModel.DEFAULT_MODEL)),
      appUrl: Config.option(Config.String("APP_URL")),
      telegramApi: Config.String("TELEGRAM_API").pipe(Config.withDefault("https://api.telegram.org")),
    }).pipe(Effect.orDie);

    return Effect.gen(function* () {
      const state = yield* Cloudflare.DurableObjectState;
      yield* migrations.apply().pipe(Effect.orDie);
      const db = makeDb(state.storage.sql);

      const chatId = Option.getOrUndefined(chatIdConfig.pipe(Option.map(Number), Option.filter(Number.isFinite)));
      const tg = yield* Tg.Telegram.pipe(
        Effect.provide(Tg.layer({ token: botToken, chatId: chatId ?? 0, apiUrl: telegramApi })),
        Effect.provide(FetchHttpClient.layer),
      );

      // --- seed deck ------------------------------------------------------
      if ((yield* db.kv.get("deck_version")) !== DECK_VERSION) {
        const at = Date.now();
        for (const w of deck) yield* db.addWord({ hr: w.hr, en: w.en, topic: w.topic, source: "seed", at });
        yield* db.kv.set("deck_version", DECK_VERSION);
      }

      // --- the model ------------------------------------------------------
      const modelLayer = PlanModel.layer(modelName);

      const refreshLocked = Effect.gen(function* () {
        const current = yield* db.kv.getJson<Credentials>("credentials");
        if (!current) return yield* new TokenError({ status: 0, code: "no_credentials" });
        if (current.expiresAt - Date.now() > 5 * 60 * 1000) return current.accessToken;
        const next = yield* refresh(current).pipe(Effect.provide(FetchHttpClient.layer));
        yield* db.kv.setJson("credentials", next);
        return next.accessToken;
      });

      const authFailure = (description: string) =>
        new AiError.AiError({
          module: "Razgovor",
          method: "accessToken",
          reason: new AiError.AuthenticationError({ kind: "InvalidKey", description }),
        });

      /** A valid access token. The DO is the only refresher; refreshes are serialized. */
      const accessToken = Effect.gen(function* () {
        const current = yield* db.kv.getJson<Credentials>("credentials");
        if (!current) return yield* Effect.fail(authFailure("no ChatGPT credentials; push them with scripts/push-tokens.ts"));
        if (current.expiresAt - Date.now() > 5 * 60 * 1000) return current.accessToken;
        const exit = yield* state.blockConcurrencyWhile(() => Effect.exit(refreshLocked));
        if (exit._tag === "Success") return exit.value;
        const error = exit.cause;
        const tokenError = error.reasons.find((r) => r._tag === "Fail")?.error;
        if (tokenError instanceof TokenError && (tokenError.terminal || tokenError.code === "no_credentials")) {
          yield* db.kv.set("model_auth_error", `refresh failed: ${tokenError.code}`);
          return yield* Effect.fail(authFailure(`refresh failed: ${tokenError.code}`));
        }
        return yield* Effect.fail(
          new AiError.AiError({
            module: "Razgovor",
            method: "accessToken",
            reason: new AiError.NetworkError({ reason: "TransportError", description: "token refresh failed" } as never),
          }),
        );
      });

      const onModelError = (label: string, error: AiError.AiError) =>
        Effect.gen(function* () {
          const kind = PlanModel.classify(error);
          yield* Effect.logWarning(`model call "${label}" failed (${kind}): ${error.message}`);
          if (kind === "usage_limit") {
            yield* db.kv.set("model_blocked_until", String(Date.now() + BLOCK_AFTER_USAGE_LIMIT));
          } else if (kind === "auth") {
            const already = yield* db.kv.get("model_auth_error");
            yield* db.kv.set("model_auth_error", error.message);
            // One notice, so I know to sign in again; then quiet.
            if (!already && chatId !== undefined) {
              yield* tg
                .send("(Razgovor) ChatGPT sign-in failed. Run `bun scripts/login.ts start` and push the tokens again.")
                .pipe(Effect.ignore);
            }
          }
        });

      /** Run a model call. None when the model is unavailable: callers stay quiet. */
      const withModel = <A>(label: string, effect: Effect.Effect<A, AiError.AiError, LanguageModel.LanguageModel>) =>
        Effect.gen(function* () {
          const blockedUntil = Number((yield* db.kv.get("model_blocked_until")) ?? 0);
          if (blockedUntil > Date.now()) return Option.none<A>();
          if (yield* db.kv.get("model_auth_error")) return Option.none<A>();
          const context = yield* Effect.context<Effect.Services<typeof accessToken>>();
          return yield* effect.pipe(
            Effect.provide(modelLayer),
            Effect.provideService(PlanModel.AccessToken, { get: accessToken.pipe(Effect.provide(context)) }),
            Effect.provide(FetchHttpClient.layer),
            Effect.map(Option.some),
            Effect.catchTag("AiError", (error) => onModelError(label, error).pipe(Effect.as(Option.none<A>()))),
          );
        });

      const generate = (label: string, prompt: Prompt.RawInput) =>
        withModel(
          label,
          LanguageModel.generateText({ prompt }).pipe(Effect.map((r) => r.text.trim())),
        ).pipe(Effect.map(Option.filter((text) => text.length > 0)));

      const generateObject = <A, I extends Record<string, any>>(
        label: string,
        schema: Schema.Codec<A, I>,
        prompt: string,
      ) =>
        withModel(
          label,
          LanguageModel.generateObject({ objectName: label, schema, prompt }).pipe(Effect.map((r) => r.value as A)),
        );

      // --- settings -------------------------------------------------------
      const settings = Effect.gen(function* () {
        const pause = yield* db.kv.get("pause_until");
        return {
          consent: (yield* db.kv.get("background_consent")) === "1",
          pauseUntil: pause ? Number(pause) : null,
        };
      });

      const localStamp = (at: number) => {
        const p = localParts(at, timeZone);
        const day = ["nedjelja", "ponedjeljak", "utorak", "srijeda", "četvrtak", "petak", "subota"][p.weekday];
        return `${p.date} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")} (${day})`;
      };

      // --- conversation ---------------------------------------------------
      const recurringMistakes = db
        .patterns()
        .pipe(Effect.map((rows) => rows.filter((r) => r.state !== "solid" && r.mistakes >= 3).map((r) => r.category)));

      const persona = (now: number, targets: ReadonlyArray<Target<Word>>, task: string) =>
        Effect.gen(function* () {
          const today = localParts(now, timeZone).date;
          return P.instructions(
            {
              now: localStamp(now),
              summary: (yield* db.kv.get("summary")) ?? null,
              facts: yield* db.facts(),
              timeline: yield* db.timeline(addDays(today, -6), today),
              targets: targets.map((t) => ({ hr: t.word.hr, en: t.word.en })),
              recurringMistakes: yield* recurringMistakes,
            },
            task,
          );
        });

      const chatPrompt = (system: string, history: ReadonlyArray<MessageRow>): Prompt.RawInput =>
        Prompt.make([
          { role: "system", content: system },
          ...history.map((m) =>
            m.role === "user"
              ? ({ role: "user", content: m.text } as const)
              : ({ role: "assistant", content: [{ type: "text", text: m.text }] } as const),
          ),
        ]);

      const pickTargets = (now: number) =>
        Effect.gen(function* () {
          const words = yield* db.words();
          const topics = (yield* db.kv.getJson<Array<string>>("topics")) ?? [];
          return selectTargets(words, now, { topics });
        });

      const initiatedLog = db.recentInitiated(50).pipe(
        Effect.map((rows) =>
          rows.map((r): Initiated => ({ id: r.id, telegramId: r.telegram_id, sentAt: r.sent_at, status: r.status })),
        ),
      );

      const analyse = (p: {
        messageId: number;
        userText: string;
        previousBot: string | null;
        reply: string;
        targets: ReadonlyArray<Target<Word>>;
        now: number;
      }) =>
        Effect.gen(function* () {
          const words = yield* db.words();
          const result = yield* generateObject(
            "analysis",
            P.Analysis,
            P.analysisPrompt({
              now: localStamp(p.now),
              previousBot: p.previousBot,
              userMessage: p.userText,
              botReply: p.reply,
              targets: p.targets.map((t) => t.word.hr),
              knownWords: words.map((w) => w.hr),
              facts: yield* db.facts(),
            }),
          );
          if (Option.isNone(result)) return;
          const a = result.value;
          for (const m of a.mistakes) {
            yield* db.addMistake({
              message_id: p.messageId,
              original: m.original,
              correction: m.correction,
              category: m.category,
              explanation: m.explanation,
              sentence: m.sentence,
              corrected_sentence: m.corrected_sentence,
              created_at: p.now,
            });
            yield* db.bumpPattern(m.category, p.now);
          }
          for (const v of a.vocab) {
            const word = yield* db.wordByHr(v.word);
            if (word) yield* db.saveProgress(word.id, applyUse(word, v.correct, p.now));
          }
          for (const w of a.new_words) yield* db.addWord({ hr: w.hr, en: w.en, topic: null, source: w.source, at: p.now });
          for (const f of a.facts) yield* db.addFact(f, p.now);
          for (const f of a.follow_ups) {
            const hours = Math.min(Math.max(f.in_hours, 1), 24 * 14);
            yield* db.addFollowUp(f.about, clampToWindow(p.now + hours * HOUR, timeZone));
          }
          if (a.topics.length > 0) yield* db.kv.setJson("topics", a.topics);
        });

      const summarize = Effect.gen(function* () {
        const rows = yield* db.unsummarized();
        if (rows.length <= SUMMARIZE_OVER) return;
        const old = rows.slice(0, rows.length - HISTORY);
        const transcript = old.map((m) => `${m.role === "user" ? "Me" : "Petra"}: ${m.text}`).join("\n");
        const summary = yield* generate("summary", P.summaryPrompt((yield* db.kv.get("summary")) ?? null, transcript));
        if (Option.isNone(summary)) return;
        yield* db.kv.set("summary", summary.value);
        yield* db.markSummarized(old[old.length - 1]!.id);
      });

      const answerQuiz = (quiz: Quiz, text: string, replyTo: number, now: number) =>
        Effect.gen(function* () {
          yield* db.kv.delete("quiz");
          const grade = gradeQuiz(quiz.hr, text);
          const word = yield* db.wordById(quiz.wordId);
          if (word) yield* db.saveProgress(word.id, applyUse(word, grade !== "wrong", now));
          const feedback =
            grade === "correct" ? `✅ Točno: ${quiz.hr}` : grade === "close" ? `👌 Skoro! Točno je: ${quiz.hr}` : `❌ ${quiz.hr}`;
          const telegramId = yield* tg.send(feedback, { replyTo });
          yield* db.addMessage({ role: "bot", text: feedback, telegramId, kind: "quiz", at: now });
        });

      const handleText = (message: Tg.Message, text: string) =>
        Effect.gen(function* () {
          const now = Date.now();
          const messageId = yield* db.addMessage({
            role: "user",
            text,
            telegramId: message.message_id,
            kind: "chat",
            at: now,
          });
          const update = onUserMessage(yield* initiatedLog, {
            messageId: message.message_id,
            at: now,
            replyToTelegramId: message.reply_to_message?.message_id,
          });
          if (update) yield* db.applyLogUpdate(update);

          const quiz = yield* db.kv.getJson<Quiz>("quiz");
          if (quiz) return yield* answerQuiz(quiz, text, message.message_id, now);

          yield* tg.typing;
          const targets = yield* pickTargets(now);
          const history = yield* db.recentMessages(HISTORY);
          const reply = yield* generate("reply", chatPrompt(yield* persona(now, targets, P.REPLY_TASK), history));
          if (Option.isNone(reply)) return;

          const telegramId = yield* tg.send(reply.value, { buttons: BUTTONS });
          const ids = targets.map((t) => t.word.id);
          yield* db.addMessage({ role: "bot", text: reply.value, telegramId, kind: "chat", targets: ids, at: Date.now() });
          yield* db.markTargeted(ids, now);

          const previousBot = yield* db.lastBotMessageBefore(messageId);
          yield* analyse({ messageId, userText: text, previousBot: previousBot?.text ?? null, reply: reply.value, targets, now });
          yield* summarize;
        });

      const handleCommand = (command: NonNullable<ReturnType<typeof parseCommand>>, rawText: string) =>
        Effect.gen(function* () {
          switch (command.kind) {
            case "pause":
              yield* db.kv.set("pause_until", String(command.until));
              yield* tg.send(`⏸️ Pauza do ${localStamp(command.until)}. /resume za nastavak.`);
              return;
            case "resume":
              yield* db.kv.delete("pause_until");
              yield* tg.send("▶️ Nastavljamo!");
              return;
            case "consent":
              if (command.on) {
                yield* db.kv.set("background_consent", "1");
                yield* tg.send(
                  "Background use is on: Razgovor may call ChatGPT on its own (openers, follow-ups, quizzes, Petra's week, weekend lessons). /consent off turns it off.",
                );
              } else {
                yield* db.kv.delete("background_consent");
                yield* tg.send("Background use is off: Razgovor only answers your messages.");
              }
              return;
            case "invalid":
              yield* tg.send("Npr. /pause 2d, /pause 3h, /pause 30m");
              return;
            case "unknown":
              if (command.command === "/start") {
                const { consent } = yield* settings;
                yield* tg.send(
                  consent
                    ? "Bok! 👋"
                    : "Bok! 👋 Razgovor replies to your messages. To let it also start conversations, send quizzes and build weekend lessons on its own, send /consent.",
                );
              } else {
                yield* tg.send(`/pause <trajanje>, /resume, /consent [off] (${rawText.split(/\s/)[0]}?)`);
              }
              return;
          }
        });

      const handleButton = (query: Tg.CallbackQuery) =>
        Effect.gen(function* () {
          yield* tg.answerCallback(query.id);
          const text = query.message?.text;
          if (!text || !query.message) return;
          const prompt =
            query.data === "tr" ? P.TRANSLATE(text) : query.data === "hint" ? P.HINT(text) : query.data === "simple" ? P.SIMPLER(text) : undefined;
          if (!prompt) return;
          yield* tg.typing;
          const result = yield* generate(`button:${query.data}`, prompt);
          if (Option.isSome(result)) yield* tg.send(result.value, { replyTo: query.message.message_id });
        });

      const handleUpdate = (update: Tg.Update) =>
        Effect.gen(function* () {
          const message = update.message;
          const query = update.callback_query;
          const fromChat = message?.chat.id ?? query?.message?.chat.id;
          if (fromChat === undefined) return;
          if (chatId === undefined) {
            // Setup mode: tell whoever writes their chat ID, nothing else.
            yield* tg.call("sendMessage", {
              chat_id: fromChat,
              text: `Chat ID: ${fromChat}\nSet TELEGRAM_CHAT_ID in .env and deploy again.`,
            });
            return;
          }
          if (fromChat !== chatId) return;
          if (query) return yield* handleButton(query);
          if (!message) return;
          if (!message.text) {
            yield* tg.send("Za sada razumijem samo tekst. 🙂");
            return;
          }
          const command = parseCommand(message.text, Date.now());
          if (command) return yield* handleCommand(command, message.text);
          yield* handleText(message, message.text);
        });

      let draining = false;
      /** Process queued updates in order. Each one is done even if it fails, so nothing loops forever. */
      const drainInbox: Effect.Effect<void, never, Effect.Services<ReturnType<typeof db.pendingUpdates>>> = Effect.gen(
        function* () {
          if (draining) return;
          draining = true;
          while (true) {
            const [next] = yield* db.pendingUpdates();
            if (!next) {
              draining = false;
              return;
            }
            yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Tg.Update))(next.body).pipe(
              Effect.flatMap(handleUpdate),
              Effect.catchCause((cause) => Effect.logError(`update ${next.update_id} failed`, cause)),
            );
            yield* db.markUpdateDone(next.update_id, Date.now());
          }
        },
      ).pipe(Effect.onExit(() => Effect.sync(() => (draining = false))));

      // --- initiated messages ----------------------------------------------
      const logInitiated = (id: string, kind: string, telegramId: number | null, status: Initiated["status"]) =>
        Effect.gen(function* () {
          if (status === "pending") for (const u of onInitiatedSent(yield* initiatedLog)) yield* db.applyLogUpdate(u);
          yield* db.addInitiated({ id, kind, telegramId, at: Date.now(), status });
        });

      const alreadyLogged = (id: string) =>
        db.first<{ id: string }>("SELECT id FROM initiated WHERE id = ?", id).pipe(Effect.map((r) => r !== undefined));

      const sendQuiz = (id: string, word: Word) =>
        Effect.gen(function* () {
          const text = `🧩 Kako se kaže: „${word.en}”?`;
          const telegramId = yield* tg.send(text);
          yield* db.addMessage({ role: "bot", text, telegramId, kind: "quiz", at: Date.now() });
          yield* db.kv.setJson("quiz", { wordId: word.id, hr: word.hr, en: word.en } satisfies Quiz);
          yield* db.kv.set("quiz_date", localParts(Date.now(), timeZone).date);
          yield* logInitiated(id, "quiz", telegramId, "pending");
        });

      const sendOpener = (id: string) =>
        Effect.gen(function* () {
          const now = Date.now();
          const followUps = yield* db.dueFollowUps(now);
          const targets = yield* pickTargets(now);
          const history = yield* db.recentMessages(HISTORY);
          const system = yield* persona(now, targets, P.openerTask(followUps.map((f) => f.about)));
          const text = yield* generate("opener", chatPrompt(system, history));
          if (Option.isNone(text)) return yield* logInitiated(id, "opener", null, "failed");
          yield* db.kv.delete("quiz");
          const telegramId = yield* tg.send(text.value, { buttons: BUTTONS });
          const ids = targets.map((t) => t.word.id);
          yield* db.addMessage({ role: "bot", text: text.value, telegramId, kind: "opener", targets: ids, at: Date.now() });
          yield* db.markTargeted(ids, now);
          yield* db.finishFollowUps(followUps.map((f) => f.id), now);
          yield* logInitiated(id, "opener", telegramId, "pending");
        });

      /** One scheduled slot: a quiz now and then when a word is due, otherwise an opener. */
      const runSlot = (id: string) =>
        Effect.gen(function* () {
          if (chatId === undefined || (yield* alreadyLogged(id))) return;
          const now = Date.now();
          const s = yield* settings;
          if (isPaused(s.pauseUntil, now)) return yield* logInitiated(id, "opener", null, "paused");
          if (!mayInitiate(s, now)) return;
          const today = localParts(now, timeZone).date;
          const due = (yield* db.words()).filter((w) => isDue(w, now)).sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0));
          const quizToday = (yield* db.kv.get("quiz_date")) === today;
          if (due.length > 0 && !quizToday && Math.random() < QUIZ_CHANCE) return yield* sendQuiz(id, due[0]!);
          yield* sendOpener(id);
        }).pipe(Effect.catchCause((cause) => Effect.logError(`slot ${id} failed`, cause)));

      // --- weekly jobs ------------------------------------------------------
      const weekOf = (date: string, weekday: number) => addDays(date, -((weekday + 6) % 7));

      const planTimeline = (week: string) =>
        Effect.gen(function* () {
          const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
          const recent = (yield* db.timeline(addDays(week, -14), addDays(week, -1))).map((e) => e.event);
          const result = yield* generateObject("timeline", P.Timeline, P.timelinePrompt(days, recent));
          if (Option.isNone(result)) return false;
          for (const e of result.value.events) {
            const offset = Math.min(Math.max(Math.round(e.day_offset), 0), 6);
            yield* db.addTimeline(addDays(week, offset), e.event, Date.now());
          }
          return true;
        });

      const buildLessons = (week: string) =>
        Effect.gen(function* () {
          const now = Date.now();
          const mistakes = yield* db.mistakesSince(now - 7 * DAY);
          const byCategory = new Map<string, typeof mistakes>();
          for (const m of mistakes) byCategory.set(m.category, [...(byCategory.get(m.category) ?? []), m]);
          const ranked = [...byCategory.entries()].sort((a, b) => b[1].length - a[1].length);
          const chosen = ranked.filter(([, ms]) => ms.length >= 2).slice(0, 3);
          if (chosen.length === 0 && ranked[0]) chosen.push(ranked[0]);
          let built = 0;
          for (const [category, ms] of chosen) {
            const examples = ms.slice(0, 8);
            const draft = yield* generateObject(
              "lesson",
              P.LessonDraft,
              P.lessonPrompt(
                category,
                examples.map((m) => ({ original: m.sentence, corrected: m.corrected_sentence, explanation: m.explanation })),
              ),
            );
            if (Option.isNone(draft)) continue;
            const seen = new Set<string>();
            const sentences = examples
              .filter((m) => !seen.has(m.sentence) && seen.add(m.sentence))
              .map((m) => ({ original: m.sentence, corrected: m.corrected_sentence }));
            yield* db.addLesson({
              id: `${week}-${category}`,
              week,
              category,
              title: draft.value.title,
              explanation: draft.value.explanation,
              sentences: JSON.stringify(sentences),
              exercises: JSON.stringify(draft.value.exercises.slice(0, 8)),
              created_at: now,
            });
            built++;
          }
          return built;
        });

      const announceLessons = (week: string) =>
        Effect.gen(function* () {
          const id = `lessons-${week}`;
          if (chatId === undefined || (yield* alreadyLogged(id))) return;
          const s = yield* settings;
          if (isPaused(s.pauseUntil, Date.now())) return yield* logInitiated(id, "lesson", null, "paused");
          const url = Option.match(appUrl, { onNone: () => "", onSome: (u) => `\n${u.replace(/\/$/, "")}/#/lessons` });
          const telegramId = yield* tg.send(`📚 Lekcije za vikend su spremne!${url}`);
          yield* logInitiated(id, "lesson", telegramId, "pending");
        }).pipe(Effect.catchCause((cause) => Effect.logError(`lesson notice ${week} failed`, cause)));

      // --- durable callbacks --------------------------------------------------
      const onInbox = yield* Alchemy.makeCallback("inbox", () => drainInbox);
      const onSlot = yield* Alchemy.makeCallback("slot", ({ id }: { id: string }) => runSlot(id));
      const onLessons = yield* Alchemy.makeCallback("lessons", ({ week }: { week: string }) => announceLessons(week));

      /** Hourly, from the Worker cron. Idempotent. */
      const tick = Effect.gen(function* () {
        yield* drainInbox;
        const now = Date.now();
        const p = localParts(now, timeZone);
        if ((yield* db.kv.get("planned_date")) !== p.date) {
          const times = planOpeners(p.date, timeZone, Math.random);
          for (const [i, at] of times.entries()) {
            const id = `${p.date}#${i}`;
            if (at > now) yield* onSlot.schedule(id, { at: new Date(at), payload: { id } });
          }
          yield* db.kv.set("planned_date", p.date);
        }
        const { consent } = yield* settings;
        if (!consent) return;
        const week = weekOf(p.date, p.weekday);
        if ((yield* db.kv.get("timeline_week")) !== week && (yield* planTimeline(week))) {
          yield* db.kv.set("timeline_week", week);
        }
        // Friday evening: build the weekend lessons, announce them Saturday morning.
        if (p.weekday === 5 && p.hour >= 18 && (yield* db.kv.get("lessons_week")) !== week) {
          const built = yield* buildLessons(week);
          yield* db.kv.set("lessons_week", week);
          if (built > 0) {
            const at = zonedTime(addDays(p.date, 1), 9, 0, timeZone);
            yield* onLessons.schedule(`lessons-${week}`, { at: new Date(at), payload: { week } });
          }
        }
      }).pipe(Effect.catchCause((cause) => Effect.logError("tick failed", cause)));

      // --- web app API ----------------------------------------------------------
      const lessonView = (id: string) =>
        db.lesson(id).pipe(
          Effect.map((l) =>
            l
              ? {
                  id: l.id,
                  week: l.week,
                  category: l.category,
                  title: l.title,
                  explanation: l.explanation,
                  sentences: JSON.parse(l.sentences) as Array<{ original: string; corrected: string }>,
                  exercises: (JSON.parse(l.exercises) as Array<{ kind: string; prompt: string; answer: string }>).map(
                    (e) => (l.submitted_at ? e : { kind: e.kind, prompt: e.prompt, answer: "" }),
                  ),
                  answers: l.answers ? (JSON.parse(l.answers) as Array<string>) : null,
                  grades: l.grades ? (JSON.parse(l.grades) as P.Grades["grades"]) : null,
                  score: l.score,
                  submittedAt: l.submitted_at,
                }
              : null,
          ),
        );

      const submitLesson = (id: string, answers: ReadonlyArray<string>) =>
        Effect.gen(function* () {
          const lesson = yield* db.lesson(id);
          if (!lesson) return { error: "not found" } as const;
          if (lesson.submitted_at) return { lesson: yield* lessonView(id) } as const;
          const exercises = JSON.parse(lesson.exercises) as Array<{ kind: string; prompt: string; answer: string }>;
          const words = yield* db.words();
          const result = yield* generateObject(
            "grades",
            P.Grades,
            P.gradePrompt({ title: lesson.title, exercises }, answers, words.map((w) => w.hr)),
          );
          if (Option.isNone(result)) return { error: "The model is unavailable right now. Try again later." } as const;
          const now = Date.now();
          const grades = exercises.map((_, i) => result.value.grades[i] ?? { correct: false, feedback: "" });
          const right = grades.filter((g) => g.correct).length;
          const score = exercises.length ? right / exercises.length : 0;
          yield* db.saveGrades(id, JSON.stringify(answers), JSON.stringify(grades), score, now);
          const pattern = (yield* db.patterns()).find((p) => p.category === lesson.category);
          const state = score >= 0.8 ? (pattern?.state === "shaky" || !pattern ? "solid" : pattern.state) : score < 0.5 ? "shaky" : (pattern?.state ?? "shaky");
          yield* db.gradePattern(lesson.category, right, exercises.length - right, state, now);
          for (const v of result.value.words) {
            const word = yield* db.wordByHr(v.word);
            if (word) yield* db.saveProgress(word.id, applyUse(word, v.correct, now));
          }
          return { lesson: yield* lessonView(id) } as const;
        });

      return {
        /** Webhook: queue the raw update and return at once. */
        enqueue: (body: string) =>
          Effect.gen(function* () {
            const updateId = (JSON.parse(body) as { update_id?: unknown }).update_id;
            if (typeof updateId !== "number") return;
            yield* db.enqueue(updateId, body, Date.now());
            yield* onInbox.schedule("inbox", { after: 0, payload: null });
          }),
        tick: () => tick,

        // admin
        setCredentials: (json: string) =>
          Effect.gen(function* () {
            const credentials = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Credentials))(json).pipe(
              Effect.option,
            );
            if (Option.isNone(credentials)) return { ok: false } as const;
            yield* db.kv.setJson("credentials", credentials.value);
            yield* db.kv.delete("model_auth_error");
            yield* db.kv.delete("model_blocked_until");
            return { ok: true } as const;
          }),
        setConsent: (on: boolean) =>
          (on ? db.kv.set("background_consent", "1") : db.kv.delete("background_consent")).pipe(Effect.as({ ok: true })),
        status: () =>
          Effect.gen(function* () {
            const credentials = yield* db.kv.getJson<Credentials>("credentials");
            const s = yield* settings;
            const count = (table: string) =>
              db.first<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).pipe(Effect.map((r) => r?.n ?? 0));
            const blocked = yield* db.kv.get("model_blocked_until");
            return {
              chatIdSet: chatId !== undefined,
              credentials: credentials ? { expiresAt: credentials.expiresAt, scopes: credentials.scopes } : null,
              authError: (yield* db.kv.get("model_auth_error")) ?? null,
              blockedUntil: blocked ? Number(blocked) : null,
              consent: s.consent,
              pauseUntil: s.pauseUntil,
              plannedDate: (yield* db.kv.get("planned_date")) ?? null,
              timeline: yield* db.timeline("0000", "9999"),
              counts: {
                words: yield* count("words"),
                messages: yield* count("messages"),
                mistakes: yield* count("mistakes"),
              },
            } satisfies Status;
          }),
        openerNow: () => runSlot(`manual-${Date.now()}`),
        buildLessonsNow: () =>
          Effect.gen(function* () {
            const p = localParts(Date.now(), timeZone);
            return { built: yield* buildLessons(weekOf(p.date, p.weekday)) };
          }),

        // web app
        mistakes: () =>
          Effect.gen(function* () {
            return {
              patterns: yield* db.patterns(),
              mistakes: yield* db.all<{
                id: number;
                original: string;
                correction: string;
                category: string;
                explanation: string;
                sentence: string;
                corrected_sentence: string;
                created_at: number;
              }>(
                "SELECT id, original, correction, category, explanation, sentence, corrected_sentence, created_at FROM mistakes ORDER BY created_at DESC LIMIT 300",
              ),
            };
          }),
        lessons: () =>
          db
            .lessons()
            .pipe(
              Effect.map((rows) =>
                rows.map((l) => ({ id: l.id, week: l.week, category: l.category, title: l.title, score: l.score, submittedAt: l.submitted_at })),
              ),
            ),
        lesson: (id: string) => lessonView(id),
        submitLesson: (id: string, answers: ReadonlyArray<string>) => submitLesson(id, answers),
        vocab: () =>
          db
            .words()
            .pipe(
              Effect.map((words) =>
                words.map((w) => ({
                  id: w.id,
                  hr: w.hr,
                  en: w.en,
                  topic: w.topic,
                  source: w.source,
                  state: w.state,
                  dueAt: w.dueAt,
                  usedCount: w.usedCount,
                  misusedCount: w.misusedCount,
                })),
              ),
            ),
      };
    }).pipe(Effect.provide(Cloudflare.DurableObjectCallbacks));
  }),
) {}
