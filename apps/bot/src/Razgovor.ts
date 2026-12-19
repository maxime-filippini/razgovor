/**
 * Razgovor itself: Petra, her memory, my vocabulary, the schedule and the
 * ChatGPT tokens. Plain Effect over `Db`; it knows nothing about Cloudflare.
 * `infra/src/Razgovor.ts` hosts it in a Durable Object and supplies the two
 * things only the runtime has: durable scheduling and an exclusive lock.
 *
 * Telegram updates are only enqueued by the webhook; the scheduled "inbox"
 * handler processes them one at a time, so a slow model call never makes
 * Telegram retry.
 */
import type { Aside, Lesson, LessonSummary, Mistakes, VocabWord } from "@razgovor/api/Api";
import { Credentials, refresh, TokenError } from "@razgovor/chatgpt/oauth";
import * as PlanModel from "@razgovor/chatgpt/PlanModel";
import { Db, type LessonRow, type Message, type Word } from "@razgovor/db/Db";
import { DEFAULT_LEVEL, parseLevel, type Level } from "@razgovor/domain/level";
import { isPaused, mayInitiate, MENU, parseCommand, type Command } from "@razgovor/domain/pause";
import { fold, gradeQuiz } from "@razgovor/domain/quiz";
import { onInitiatedSent, onUserMessage, type InitiatedStatus } from "@razgovor/domain/replyLog";
import { selectTargets, type Target } from "@razgovor/domain/targets";
import { addDays, clampToWindow, localParts, planOpeners, zonedTime } from "@razgovor/domain/time";
import { applyUse, DAY, isDue } from "@razgovor/domain/words";
import * as Tg from "@razgovor/telegram";
import * as AiError from "effect/ai/AiError";
import * as LanguageModel from "effect/ai/LanguageModel";
import * as Prompt from "effect/ai/Prompt";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import deck from "../seed/deck.json";
import { MODELS, type Job } from "./models.ts";
import * as P from "./prompts.ts";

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

const Quiz = Schema.fromJsonString(Schema.Struct({ wordId: Schema.Number, hr: Schema.String, en: Schema.String }));
type Quiz = typeof Quiz.Type;
const Topics = Schema.fromJsonString(Schema.Array(Schema.String));
const WordList = Schema.fromJsonString(Schema.Array(Schema.String));
/** Keep the "already shown" list short enough for the prompt. */
const DIACRITICS_SHOWN_MAX = 200;
const StoredCredentials = Schema.fromJsonString(Credentials);

/** Read when the Durable Object is constructed, so Alchemy binds the values. */
export const config = Config.all({
  botToken: Config.Redacted("TELEGRAM_BOT_TOKEN"),
  /** Empty at first (setup mode), so read as text. */
  chatId: Config.option(Config.String("TELEGRAM_CHAT_ID")),
  timeZone: Config.String("TIMEZONE").pipe(Config.withDefault("Europe/Zagreb")),
  appUrl: Config.option(Config.String("APP_URL")),
  telegramApi: Config.String("TELEGRAM_API").pipe(Config.withDefault("https://api.telegram.org")),
});
export type RazgovorConfig = Config.Success<typeof config>;

/**
 * The scheduled work Razgovor hands to the runtime. `RT` is what the
 * runtime's own effects (scheduling, the lock) need from it.
 */
export interface Handlers<RT> {
  readonly inbox: Effect.Effect<void, never, RT>;
  readonly slot: (id: string) => Effect.Effect<void, never, RT>;
  readonly lessons: (week: string) => Effect.Effect<void, never, RT>;
}

/** Durable scheduling, from the runtime. Scheduling the same id again replaces it. */
export interface Scheduler<RT> {
  readonly inbox: Effect.Effect<void, never, RT>;
  readonly slot: (id: string, at: number) => Effect.Effect<void, never, RT>;
  readonly lessons: (week: string, at: number) => Effect.Effect<void, never, RT>;
}

export interface Status {
  readonly chatIdSet: boolean;
  readonly credentials: { readonly expiresAt: number; readonly scopes: ReadonlyArray<string> } | null;
  readonly authError: string | null;
  readonly blockedUntil: number | null;
  readonly consent: boolean;
  readonly pauseUntil: number | null;
  readonly level: Level;
  readonly plannedDate: string | null;
  readonly timeline: ReadonlyArray<{ readonly day: string; readonly event: string }>;
  readonly counts: { readonly words: number; readonly messages: number; readonly mistakes: number };
}

export type SubmitResult =
  | { readonly _tag: "Graded"; readonly lesson: Lesson }
  | { readonly _tag: "NotFound" }
  | { readonly _tag: "ModelUnavailable" };

export const make = <R, RT = never>(options: {
  readonly config: RazgovorConfig;
  /** Runs an effect with no other event interleaving (the token refresh). */
  readonly exclusive: <A>(effect: Effect.Effect<A, never, RT>) => Effect.Effect<A, never, RT>;
  readonly scheduler: (handlers: Handlers<RT>) => Effect.Effect<Scheduler<RT>, never, R>;
}) =>
  Effect.gen(function* () {
    const db = yield* Db;
    const { botToken, timeZone, appUrl, telegramApi } = options.config;
    const chatId = Option.getOrUndefined(options.config.chatId.pipe(Option.map(Number), Option.filter(Number.isFinite)));
    const tg = yield* Tg.Telegram.pipe(
      Effect.provide(Tg.layer({ token: botToken, chatId: chatId ?? 0, apiUrl: telegramApi })),
      Effect.provide(FetchHttpClient.layer),
    );

    // --- seed deck ------------------------------------------------------
    if (Option.getOrUndefined(yield* db.kv.get("deck_version")) !== DECK_VERSION) {
      const createdAt = Date.now();
      for (const w of deck) yield* db.addWord({ hr: w.hr, en: w.en, topic: w.topic, source: "seed", createdAt });
      yield* db.kv.set("deck_version", DECK_VERSION);
    }

    // --- the model ------------------------------------------------------
    // Each call picks its own model and effort (models.ts) on top of this layer.
    const modelLayer = PlanModel.layer();
    const credentials = db.kv.getJson("credentials", StoredCredentials);

    const refreshLocked = Effect.gen(function* () {
      const current = yield* credentials;
      if (Option.isNone(current)) return yield* new TokenError({ status: 0, code: "no_credentials" });
      if (current.value.expiresAt - Date.now() > 5 * 60 * 1000) return current.value.accessToken;
      const next = yield* refresh(current.value).pipe(Effect.provide(FetchHttpClient.layer));
      yield* db.kv.setJson("credentials", StoredCredentials, next);
      return next.accessToken;
    });

    const authFailure = (description: string) =>
      new AiError.AiError({
        module: "Razgovor",
        method: "accessToken",
        reason: new AiError.AuthenticationError({ kind: "InvalidKey", description }),
      });

    /** A valid access token. Razgovor is the only refresher (refresh tokens rotate), and refreshes are exclusive. */
    const accessToken = Effect.gen(function* () {
      const current = yield* credentials;
      if (Option.isNone(current)) return yield* Effect.fail(authFailure("no ChatGPT credentials; push them with tools/push-tokens.ts"));
      if (current.value.expiresAt - Date.now() > 5 * 60 * 1000) return current.value.accessToken;
      const exit = yield* options.exclusive(Effect.exit(refreshLocked));
      if (exit._tag === "Success") return exit.value;
      const tokenError = exit.cause.reasons.find((r) => r._tag === "Fail")?.error;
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
          if (Option.isNone(already) && chatId !== undefined) {
            yield* tg
              .send("(Razgovor) ChatGPT sign-in failed. Run `bun run login` and push the tokens again.")
              .pipe(Effect.ignore);
          }
        }
      });

    /** Run a model call for a job. None when the model is unavailable: callers stay quiet. */
    const withModel = <A>(job: Job, effect: Effect.Effect<A, AiError.AiError, LanguageModel.LanguageModel>, label: string = job) =>
      Effect.gen(function* () {
        const blockedUntil = Number(Option.getOrElse(yield* db.kv.get("model_blocked_until"), () => "0"));
        if (blockedUntil > Date.now()) return Option.none<A>();
        if (Option.isSome(yield* db.kv.get("model_auth_error"))) return Option.none<A>();
        return yield* effect.pipe(
          PlanModel.using(MODELS[job]),
          Effect.provide(modelLayer),
          Effect.provideService(PlanModel.AccessToken, { get: accessToken }),
          Effect.provide(FetchHttpClient.layer),
          Effect.map(Option.some),
          Effect.catchTag("AiError", (error) => onModelError(label, error).pipe(Effect.as(Option.none<A>()))),
        );
      });

    const generate = (job: Job, prompt: Prompt.RawInput, label: string = job) =>
      withModel(
        job,
        LanguageModel.generateText({ prompt }).pipe(Effect.map((r) => r.text.trim())),
        label,
      ).pipe(Effect.map(Option.filter((text) => text.length > 0)));

    const generateObject = <A, I extends Record<string, any>>(job: Job, schema: Schema.Codec<A, I>, prompt: string) =>
      withModel(
        job,
        LanguageModel.generateObject({ objectName: job, schema, prompt }).pipe(Effect.map((r) => r.value as A)),
      );

    // --- settings -------------------------------------------------------
    const settings = Effect.gen(function* () {
      const pause = yield* db.kv.get("pause_until");
      const level = (yield* db.kv.get("level")).pipe(Option.flatMapNullishOr(parseLevel));
      return {
        consent: Option.contains(yield* db.kv.get("background_consent"), "1"),
        pauseUntil: Option.match(pause, { onNone: () => null, onSome: Number }),
        level: Option.getOrElse(level, () => DEFAULT_LEVEL),
      };
    });
    const level = Effect.map(settings, (s) => s.level);
    const setConsent = (on: boolean) => (on ? db.kv.set("background_consent", "1") : db.kv.delete("background_consent"));
    const setLevel = (value: Level) => db.kv.set("level", value);
    const kvString = (key: string) => Effect.map(db.kv.get(key), Option.getOrNull);

    const localStamp = (at: number) => {
      const p = localParts(at, timeZone);
      const day = ["nedjelja", "ponedjeljak", "utorak", "srijeda", "četvrtak", "petak", "subota"][p.weekday];
      return `${p.date} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")} (${day})`;
    };

    // --- conversation ---------------------------------------------------
    /** Words whose č/ć/š/ž/đ spelling Petra has shown, newest last. Petra reuses the others. */
    const diacriticsShown = Effect.map(db.kv.getJson("diacritics_shown", WordList), Option.getOrElse(() => []));
    const markDiacriticsShown = (words: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        if (words.length === 0) return;
        const fresh = words.map((w) => w.toLocaleLowerCase("hr"));
        const kept = (yield* diacriticsShown).filter((w) => !fresh.includes(w));
        yield* db.kv.setJson("diacritics_shown", WordList, [...kept, ...fresh].slice(-DIACRITICS_SHOWN_MAX));
      });

    const recurringMistakes = db.patterns.pipe(
      Effect.map((rows) => rows.filter((r) => r.state !== "solid" && r.mistakes >= 3).map((r) => r.category)),
    );

    const persona = (now: number, targets: ReadonlyArray<Target<Word>>, task: string) =>
      Effect.gen(function* () {
        const today = localParts(now, timeZone).date;
        return P.instructions(
          {
            level: yield* level,
            now: localStamp(now),
            summary: yield* kvString("summary"),
            facts: yield* db.facts,
            timeline: yield* db.timeline(addDays(today, -6), today),
            targets: targets.map((t) => ({ hr: t.word.hr, en: t.word.en })),
            recurringMistakes: yield* recurringMistakes,
            diacriticsShown: yield* diacriticsShown,
          },
          task,
        );
      });

    const chatPrompt = (system: string, history: ReadonlyArray<Message>): Prompt.RawInput =>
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
        const words = yield* db.words;
        const topics = Option.getOrElse(yield* db.kv.getJson("topics", Topics), () => []);
        return selectTargets(words, now, { topics });
      });

    const initiatedLog = db.recentInitiated(50);

    const analyse = (p: {
      messageId: number;
      userText: string;
      previousBot: string | null;
      reply: string;
      targets: ReadonlyArray<Target<Word>>;
      now: number;
    }) =>
      Effect.gen(function* () {
        const words = yield* db.words;
        const result = yield* generateObject(
          "analysis",
          P.Analysis,
          P.analysisPrompt({
            level: yield* level,
            now: localStamp(p.now),
            previousBot: p.previousBot,
            userMessage: p.userText,
            botReply: p.reply,
            targets: p.targets.map((t) => t.word.hr),
            knownWords: words.map((w) => w.hr),
            facts: yield* db.facts,
          }),
        );
        if (Option.isNone(result)) return;
        const a = result.value;
        for (const m of a.mistakes) {
          yield* db.addMistake({
            messageId: p.messageId,
            original: m.original,
            correction: m.correction,
            category: m.category,
            explanation: m.explanation,
            sentence: m.sentence,
            correctedSentence: m.corrected_sentence,
            createdAt: p.now,
          });
          yield* db.bumpPattern(m.category, p.now);
        }
        for (const v of a.vocab) {
          const word = yield* db.wordByHr(v.word);
          if (Option.isSome(word)) yield* db.saveProgress(word.value.id, applyUse(word.value, v.correct, p.now));
        }
        for (const w of a.new_words)
          yield* db.addWord({ hr: w.hr, en: w.en, topic: null, source: w.source, kind: w.kind, createdAt: p.now });
        for (const f of a.facts) yield* db.addFact(f, p.now);
        for (const f of a.follow_ups) {
          const hours = Math.min(Math.max(f.in_hours, 1), 24 * 14);
          yield* db.addFollowUp(f.about, clampToWindow(p.now + hours * HOUR, timeZone));
        }
        if (a.topics.length > 0) yield* db.kv.setJson("topics", Topics, a.topics);
        // Petra's reply is written before this analysis, so it only counts as shown if she used the spelling.
        const replyWords = new Set(p.reply.toLocaleLowerCase("hr").split(/[^\p{L}]+/u));
        yield* markDiacriticsShown(a.diacritics.map((d) => d.correct).filter((w) => replyWords.has(w.toLocaleLowerCase("hr"))));
      });

    const summarize = Effect.gen(function* () {
      const rows = yield* db.unsummarized;
      if (rows.length <= SUMMARIZE_OVER) return;
      const old = rows.slice(0, rows.length - HISTORY);
      const transcript = old.map((m) => `${m.role === "user" ? "Me" : "Petra"}: ${m.text}`).join("\n");
      const summary = yield* generate("summary", P.summaryPrompt(yield* kvString("summary"), transcript));
      if (Option.isNone(summary)) return;
      yield* db.kv.set("summary", summary.value);
      yield* db.markSummarized(old[old.length - 1]!.id);
    });

    const answerQuiz = (quiz: Quiz, text: string, replyTo: number, now: number) =>
      Effect.gen(function* () {
        yield* db.kv.delete("quiz");
        const grade = gradeQuiz(quiz.hr, text);
        const word = yield* db.wordById(quiz.wordId);
        if (Option.isSome(word)) yield* db.saveProgress(word.value.id, applyUse(word.value, grade !== "wrong", now));
        const feedback =
          grade === "correct" ? `✅ Točno: ${quiz.hr}` : grade === "close" ? `👌 Skoro! Točno je: ${quiz.hr}` : `❌ ${quiz.hr}`;
        const telegramId = yield* tg.send(feedback, { replyTo });
        yield* db.addMessage({ role: "bot", text: feedback, telegramId, kind: "quiz", createdAt: now });
      });

    const handleText = (message: Tg.Message, text: string) =>
      Effect.gen(function* () {
        const now = Date.now();
        const messageId = yield* db.addMessage({ role: "user", text, telegramId: message.message_id, kind: "chat", createdAt: now });
        const update = onUserMessage(yield* initiatedLog, {
          messageId: message.message_id,
          at: now,
          replyToTelegramId: message.reply_to_message?.message_id,
        });
        if (update) yield* db.applyLogUpdate(update);

        const quiz = yield* db.kv.getJson("quiz", Quiz);
        if (Option.isSome(quiz)) return yield* answerQuiz(quiz.value, text, message.message_id, now);

        yield* tg.typing;
        const targets = yield* pickTargets(now);
        const history = yield* db.recentMessages(HISTORY);
        const reply = yield* generate("reply", chatPrompt(yield* persona(now, targets, P.REPLY_TASK), history));
        if (Option.isNone(reply)) return;

        const telegramId = yield* tg.send(reply.value, { buttons: BUTTONS });
        const ids = targets.map((t) => t.word.id);
        yield* db.addMessage({ role: "bot", text: reply.value, telegramId, kind: "chat", targets: ids, createdAt: Date.now() });
        yield* db.markTargeted(ids, now);

        const previousBot = yield* db.lastBotMessageBefore(messageId);
        yield* analyse({
          messageId,
          userText: text,
          previousBot: Option.match(previousBot, { onNone: () => null, onSome: (m) => m.text }),
          reply: reply.value,
          targets,
          now,
        });
        yield* summarize;
      });

    const USAGE = "/save <riječ ili izraz>, /ask <question>, /pause <trajanje>, /resume, /level [A1-C2], /consent [off]";

    /** The last 💡/🇬🇧/🐢 output: an /ask soon after is probably about it. */
    const LastHelper = Schema.fromJsonString(Schema.Struct({ text: Schema.String, at: Schema.Number }));
    const HELPER_FRESH_MS = 30 * 60_000;

    const ask = (question: string, repliedTo: string | undefined) =>
      Effect.gen(function* () {
        yield* tg.typing;
        const now = Date.now();
        const helper = (yield* db.kv.getJson("last_helper", LastHelper)).pipe(
          Option.filter((h) => now - h.at < HELPER_FRESH_MS),
          Option.map((h) => h.text),
        );
        const about = repliedTo ?? Option.getOrNull(helper);
        const recent = (yield* db.recentMessages(6)).map((m) => `${m.role === "user" ? "Learner" : "Friend"}: ${m.text}`).join("\n");
        const result = yield* generateObject(
          "aside",
          P.AsideAnswer,
          P.asidePrompt({ question, about, recent, level: yield* level }),
        );
        if (Option.isNone(result)) {
          yield* tg.send("Couldn't reach the model right now. Try again later.");
          return;
        }
        const { answer, entries } = result.value;
        for (const e of entries.slice(0, 2)) yield* db.saveWord({ hr: e.hr, en: e.en, note: e.note, kind: e.kind, createdAt: now });
        yield* db.addAside({ question, answer, context: about, createdAt: now });
        const saved = entries.slice(0, 2).map((e) => `📌 ${e.hr} — ${e.en}`);
        yield* tg.send([`💬 ${answer}`, ...(saved.length ? ["", ...saved] : [])].join("\n"));
      });

    /** The message the phrase came from: the latest of Petra's recent messages that contains it, else her last one. */
    const phraseContext = (phrase: string) =>
      Effect.gen(function* () {
        const bot = (yield* db.recentMessages(HISTORY)).filter((m) => m.role === "bot").reverse();
        const key = fold(phrase);
        return (bot.find((m) => fold(m.text).includes(key)) ?? bot[0])?.text ?? null;
      });

    const savePhrase = (phrase: string) =>
      Effect.gen(function* () {
        yield* tg.typing;
        const saved = yield* generateObject(
          "phrase",
          P.SavedPhrase,
          P.phrasePrompt({ phrase, context: yield* phraseContext(phrase), level: yield* level }),
        );
        if (Option.isNone(saved)) {
          yield* tg.send("Ne mogu sad do modela, pokušaj kasnije. (Couldn't reach the model, nothing saved.)");
          return;
        }
        const { hr, en, kind, note } = saved.value;
        yield* db.saveWord({ hr, en, note, kind, createdAt: Date.now() });
        yield* tg.send(`📌 ${hr} — ${en}

${note}`);
      });

    const handleCommand = (command: Command, rawText: string, repliedTo: string | undefined) =>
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
            yield* setConsent(command.on);
            yield* tg.send(
              command.on
                ? "Background use is on: Razgovor may call ChatGPT on its own (openers, follow-ups, quizzes, Petra's week, weekend lessons). /consent off turns it off."
                : "Background use is off: Razgovor only answers your messages.",
            );
            return;
          case "level":
            if (command.level) yield* setLevel(command.level);
            yield* tg.send(`Razina: ${command.level ?? (yield* level)}. Promjena: /level A1 … C2`);
            return;
          case "save":
            return yield* savePhrase(command.phrase);
          case "ask":
            return yield* ask(command.question, repliedTo);
          case "invalid":
            yield* tg.send(
              command.command === "/level"
                ? "Npr. /level B1 (A1, A2, B1, B2, C1, C2)"
                : command.command === "/save"
                  ? "Npr. /save ovakvo vrijeme"
                  : command.command === "/ask"
                    ? "E.g. /ask is vjetra from vjetar? (reply to a message to ask about it)"
                    : "Npr. /pause 2d, /pause 3h, /pause 30m",
            );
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
              yield* tg.send(`${USAGE} (${rawText.split(/\s/)[0]}?)`);
            }
            return;
        }
      });

    /** Keep Telegram's "/" menu in step with MENU; only calls Telegram when the list changed. */
    const syncCommands = Effect.gen(function* () {
      if (chatId === undefined) return;
      const wanted = JSON.stringify(MENU);
      if (Option.contains(yield* db.kv.get("telegram_commands"), wanted)) return;
      yield* tg.call("setMyCommands", { commands: MENU, scope: { type: "chat", chat_id: chatId } });
      yield* db.kv.set("telegram_commands", wanted);
    }).pipe(Effect.catchCause((cause) => Effect.logError("setMyCommands failed", cause)));

    const handleButton = (query: Tg.CallbackQuery) =>
      Effect.gen(function* () {
        yield* tg.answerCallback(query.id);
        const text = query.message?.text;
        if (!text || !query.message) return;
        const current = yield* level;
        const prompt =
          query.data === "tr"
            ? P.TRANSLATE(text)
            : query.data === "hint"
              ? P.HINT(text, current)
              : query.data === "simple"
                ? P.SIMPLER(text, current)
                : undefined;
        if (!prompt) return;
        yield* tg.typing;
        const result = yield* generate("button", prompt, `button:${query.data}`);
        if (Option.isNone(result)) return;
        yield* tg.send(result.value, { replyTo: query.message.message_id });
        yield* db.kv.setJson("last_helper", LastHelper, { text: result.value, at: Date.now() });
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
        if (command) return yield* handleCommand(command, message.text, message.reply_to_message?.text);
        yield* handleText(message, message.text);
      });

    const decodeUpdate = Schema.decodeUnknownEffect(Schema.fromJsonString(Tg.Update));
    let draining = false;
    /** Process queued updates in order. Each one is done even if it fails, so nothing loops forever. */
    const drainInbox: Effect.Effect<void, never, RT> = Effect.gen(function* () {
      if (draining) return;
      draining = true;
      yield* syncCommands;
      while (true) {
        const [next] = yield* db.pendingUpdates;
        if (!next) return;
        yield* decodeUpdate(next.body).pipe(
          Effect.flatMap(handleUpdate),
          Effect.catchCause((cause) => Effect.logError(`update ${next.updateId} failed`, cause)),
        );
        yield* db.markUpdateDone(next.updateId, Date.now());
      }
    }).pipe(Effect.ensuring(Effect.sync(() => (draining = false))));

    // --- initiated messages ----------------------------------------------
    const logInitiated = (id: string, kind: string, telegramId: number | null, status: InitiatedStatus) =>
      Effect.gen(function* () {
        if (status === "pending") for (const u of onInitiatedSent(yield* initiatedLog)) yield* db.applyLogUpdate(u);
        yield* db.addInitiated({ id, kind, telegramId, sentAt: Date.now(), status });
      });

    const alreadyLogged = (id: string) => Effect.map(db.initiatedById(id), Option.isSome);

    const sendQuiz = (id: string, word: Word) =>
      Effect.gen(function* () {
        const text = `🧩 Kako se kaže: „${word.en}”?`;
        const telegramId = yield* tg.send(text);
        yield* db.addMessage({ role: "bot", text, telegramId, kind: "quiz", createdAt: Date.now() });
        yield* db.kv.setJson("quiz", Quiz, { wordId: word.id, hr: word.hr, en: word.en });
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
        yield* db.addMessage({ role: "bot", text: text.value, telegramId, kind: "opener", targets: ids, createdAt: Date.now() });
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
        const due = (yield* db.words).filter((w) => isDue(w, now)).sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0));
        const quizToday = Option.contains(yield* db.kv.get("quiz_date"), today);
        if (due.length > 0 && !quizToday && Math.random() < QUIZ_CHANCE) return yield* sendQuiz(id, due[0]!);
        yield* sendOpener(id);
      }).pipe(Effect.catchCause((cause) => Effect.logError(`slot ${id} failed`, cause)));

    // --- weekly jobs ------------------------------------------------------
    const weekOf = (date: string, weekday: number) => addDays(date, -((weekday + 6) % 7));

    const planTimeline = (week: string) =>
      Effect.gen(function* () {
        const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
        const recent = (yield* db.timeline(addDays(week, -14), addDays(week, -1))).map((e) => e.event);
        const result = yield* generateObject("timeline", P.Timeline, P.timelinePrompt(days, recent, yield* level));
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
        const mistakes = yield* db.mistakes(now - 7 * DAY, 1000);
        const byCategory = new Map<string, typeof mistakes>();
        for (const m of mistakes) byCategory.set(m.category, [...(byCategory.get(m.category) ?? []), m]);
        const ranked = [...byCategory.entries()].sort((a, b) => b[1].length - a[1].length);
        const chosen = ranked.filter(([, ms]) => ms.length >= 2).slice(0, 3);
        if (chosen.length === 0 && ranked[0]) chosen.push(ranked[0]);
        const current = yield* level;
        let built = 0;
        for (const [category, ms] of chosen) {
          const examples = ms.slice(0, 8);
          const draft = yield* generateObject(
            "lesson",
            P.LessonDraft,
            P.lessonPrompt(
              category,
              examples.map((m) => ({ original: m.sentence, corrected: m.correctedSentence, explanation: m.explanation })),
              current,
            ),
          );
          if (Option.isNone(draft)) continue;
          const seen = new Set<string>();
          const sentences = examples
            .filter((m) => !seen.has(m.sentence) && seen.add(m.sentence))
            .map((m) => ({ original: m.sentence, corrected: m.correctedSentence }));
          yield* db.addLesson({
            id: `${week}-${category}`,
            week,
            category,
            title: draft.value.title,
            explanation: draft.value.explanation,
            sentences,
            exercises: draft.value.exercises.slice(0, 8),
            createdAt: now,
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

    const schedule = yield* options.scheduler({ inbox: drainInbox, slot: runSlot, lessons: announceLessons });

    /** Hourly, from the Worker cron. Idempotent. */
    const tick = Effect.gen(function* () {
      yield* drainInbox;
      yield* syncCommands;
      const now = Date.now();
      const p = localParts(now, timeZone);
      if (!Option.contains(yield* db.kv.get("planned_date"), p.date)) {
        const times = planOpeners(p.date, timeZone, Math.random);
        for (const [i, at] of times.entries()) if (at > now) yield* schedule.slot(`${p.date}#${i}`, at);
        yield* db.kv.set("planned_date", p.date);
      }
      const { consent } = yield* settings;
      if (!consent) return;
      const week = weekOf(p.date, p.weekday);
      if (!Option.contains(yield* db.kv.get("timeline_week"), week) && (yield* planTimeline(week))) {
        yield* db.kv.set("timeline_week", week);
      }
      // Friday evening: build the weekend lessons, announce them Saturday morning.
      if (p.weekday === 5 && p.hour >= 18 && !Option.contains(yield* db.kv.get("lessons_week"), week)) {
        const built = yield* buildLessons(week);
        yield* db.kv.set("lessons_week", week);
        if (built > 0) yield* schedule.lessons(week, zonedTime(addDays(p.date, 1), 9, 0, timeZone));
      }
    }).pipe(Effect.catchCause((cause) => Effect.logError("tick failed", cause)));

    // --- web app data ---------------------------------------------------------
    const summary = (l: LessonRow): LessonSummary => ({
      id: l.id,
      week: l.week,
      category: l.category,
      title: l.title,
      score: l.score,
      submittedAt: l.submittedAt,
    });
    /** Answers stay hidden until the lesson is submitted. */
    const lessonView = (l: LessonRow): Lesson => ({
      ...summary(l),
      explanation: l.explanation,
      sentences: l.sentences,
      exercises: l.submittedAt ? l.exercises : l.exercises.map((e) => ({ ...e, answer: "" })),
      answers: l.answers,
      grades: l.grades,
    });

    const submitLesson = (id: string, answers: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const found = yield* db.lesson(id);
        if (Option.isNone(found)) return { _tag: "NotFound" } as const;
        const lesson = found.value;
        if (lesson.submittedAt) return { _tag: "Graded", lesson: lessonView(lesson) } as const;
        const words = yield* db.words;
        const result = yield* generateObject(
          "grades",
          P.Grades,
          P.gradePrompt({ title: lesson.title, exercises: lesson.exercises }, answers, words.map((w) => w.hr)),
        );
        if (Option.isNone(result)) return { _tag: "ModelUnavailable" } as const;
        const now = Date.now();
        const grades = lesson.exercises.map((_, i) => result.value.grades[i] ?? { correct: false, feedback: "" });
        const right = grades.filter((g) => g.correct).length;
        const score = lesson.exercises.length ? right / lesson.exercises.length : 0;
        yield* db.saveGrades({ id, answers, grades, score, submittedAt: now });
        const pattern = (yield* db.patterns).find((p) => p.category === lesson.category);
        const state =
          score >= 0.8
            ? pattern?.state === "shaky" || !pattern
              ? "solid"
              : pattern.state
            : score < 0.5
              ? "shaky"
              : (pattern?.state ?? "shaky");
        yield* db.gradePattern(lesson.category, right, lesson.exercises.length - right, state, now);
        for (const v of result.value.words) {
          const word = yield* db.wordByHr(v.word);
          if (Option.isSome(word)) yield* db.saveProgress(word.value.id, applyUse(word.value, v.correct, now));
        }
        return { _tag: "Graded", lesson: lessonView({ ...lesson, answers, grades, score, submittedAt: now }) } as const;
      });

    return {
      /** Webhook: queue the raw update and return at once. */
      enqueue: (body: string) =>
        Effect.gen(function* () {
          const updateId = (JSON.parse(body) as { update_id?: unknown }).update_id;
          if (typeof updateId !== "number") return;
          yield* db.enqueue(updateId, body, Date.now());
          yield* schedule.inbox;
        }),
      tick: () => tick,

      // admin
      setCredentials: (json: string) =>
        Effect.gen(function* () {
          const decoded = yield* Schema.decodeUnknownEffect(StoredCredentials)(json).pipe(Effect.option);
          if (Option.isNone(decoded)) return { ok: false } as const;
          yield* db.kv.setJson("credentials", StoredCredentials, decoded.value);
          yield* db.kv.delete("model_auth_error");
          yield* db.kv.delete("model_blocked_until");
          return { ok: true } as const;
        }),
      deleteMistake: (id: number) => db.deleteMistake(id).pipe(Effect.map((deleted) => ({ ok: deleted }))),
      setConsent: (on: boolean) => setConsent(on).pipe(Effect.as({ ok: true } as const)),
      setLevel: (value: string) =>
        Effect.gen(function* () {
          const parsed = parseLevel(value);
          if (!parsed) return { ok: false } as const;
          yield* setLevel(parsed);
          return { ok: true, level: parsed } as const;
        }),
      status: () =>
        Effect.gen(function* () {
          const creds = yield* credentials;
          const s = yield* settings;
          const blocked = yield* kvString("model_blocked_until");
          return {
            chatIdSet: chatId !== undefined,
            credentials: Option.match(creds, {
              onNone: () => null,
              onSome: (c) => ({ expiresAt: c.expiresAt, scopes: c.scopes }),
            }),
            authError: yield* kvString("model_auth_error"),
            blockedUntil: blocked ? Number(blocked) : null,
            consent: s.consent,
            pauseUntil: s.pauseUntil,
            level: s.level,
            plannedDate: yield* kvString("planned_date"),
            timeline: yield* db.timeline("0000", "9999"),
            counts: {
              words: yield* db.count("words"),
              messages: yield* db.count("messages"),
              mistakes: yield* db.count("mistakes"),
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
          return { patterns: yield* db.patterns, mistakes: yield* db.mistakes(0, 300) } satisfies Mistakes;
        }),
      lessons: () => db.lessons.pipe(Effect.map((rows): ReadonlyArray<LessonSummary> => rows.map(summary))),
      /** null when there is no such lesson (values cross an RPC boundary, so no Option). */
      lesson: (id: string) => db.lesson(id).pipe(Effect.map((l) => Option.getOrNull(Option.map(l, lessonView)))),
      submitLesson: (id: string, answers: ReadonlyArray<string>): Effect.Effect<SubmitResult> => submitLesson(id, answers),
      vocab: () =>
        db.words.pipe(
          Effect.map((words): ReadonlyArray<VocabWord> =>
            words.map((w) => ({
              id: w.id,
              hr: w.hr,
              en: w.en,
              topic: w.topic,
              source: w.source,
              note: w.note,
              kind: w.kind,
              state: w.state,
              dueAt: w.dueAt,
              usedCount: w.usedCount,
              misusedCount: w.misusedCount,
            })),
          ),
        ),
      asides: (): Effect.Effect<ReadonlyArray<Aside>> => db.asides(),
    };
  });

export type Razgovor = Effect.Success<ReturnType<typeof make>>;
