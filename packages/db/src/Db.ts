/**
 * Every query Razgovor runs, over any Effect `SqlClient` (the Durable
 * Object's SQLite in production, `node:sqlite` in tests). Rows are decoded
 * with Schemas, so a column that drifts from its type fails loudly.
 *
 * The client must map names: camelCase in TypeScript, snake_case in SQL
 * (`transforms` below). The schema is in `migrations/`.
 */
import { Aside, Exercise, Grade, Mistake, Pattern, Sentence, WordState } from "@razgovor/api/Api";
import type { LogUpdate } from "@razgovor/domain/replyLog";
import { wordKind, type WordKind, type WordProgress } from "@razgovor/domain/words";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlSchema from "effect/sql/SqlSchema";
import * as Str from "effect/String";

/** Name transforms every client of this module must use. */
export const transforms = {
  transformQueryNames: Str.camelToSnake,
  transformResultNames: Str.snakeToCamel,
} as const;

// --- row schemas ------------------------------------------------------------

export const Word = Schema.Struct({
  id: Schema.Number,
  hr: Schema.String,
  en: Schema.String,
  topic: Schema.NullOr(Schema.String),
  /** seed | english | introduced | mistake | lesson | saved */
  source: Schema.String,
  /** Explanation for words saved with /save. */
  note: Schema.NullOr(Schema.String),
  kind: Schema.Literals(["word", "phrase"]),
  state: WordState,
  intervalDays: Schema.Number,
  dueAt: Schema.NullOr(Schema.Number),
  usedCount: Schema.Number,
  misusedCount: Schema.Number,
  lastUsedAt: Schema.NullOr(Schema.Number),
  lastMisusedAt: Schema.NullOr(Schema.Number),
  lastTargetedAt: Schema.NullOr(Schema.Number),
  createdAt: Schema.Number,
});
export type Word = typeof Word.Type;

/** A JSON array of word ids, stored as text. */
const WordIds = Schema.fromJsonString(Schema.Array(Schema.Number));

export const Message = Schema.Struct({
  id: Schema.Number,
  role: Schema.Literals(["user", "bot"]),
  text: Schema.String,
  telegramId: Schema.NullOr(Schema.Number),
  /** chat | opener | quiz | lesson | note */
  kind: Schema.String,
  /** The target words given to the model for this bot message. */
  targets: Schema.NullOr(WordIds),
  createdAt: Schema.Number,
  summarized: Schema.Number,
});
export type Message = typeof Message.Type;

export const InitiatedStatus = Schema.Literals(["pending", "answered", "unanswered", "paused", "failed"]);

export const Initiated = Schema.Struct({
  id: Schema.String,
  /** opener | quiz | lesson */
  kind: Schema.String,
  telegramId: Schema.NullOr(Schema.Number),
  sentAt: Schema.Number,
  answeredAt: Schema.NullOr(Schema.Number),
  latencyMs: Schema.NullOr(Schema.Number),
  answerMessageId: Schema.NullOr(Schema.Number),
  status: InitiatedStatus,
});
export type Initiated = typeof Initiated.Type;

export const LessonRow = Schema.Struct({
  id: Schema.String,
  /** Local date of the Monday of the lesson's week. */
  week: Schema.String,
  category: Schema.String,
  title: Schema.String,
  explanation: Schema.String,
  sentences: Schema.fromJsonString(Schema.Array(Sentence)),
  exercises: Schema.fromJsonString(Schema.Array(Exercise)),
  answers: Schema.NullOr(Schema.fromJsonString(Schema.Array(Schema.String))),
  grades: Schema.NullOr(Schema.fromJsonString(Schema.Array(Grade))),
  score: Schema.NullOr(Schema.Number),
  createdAt: Schema.Number,
  submittedAt: Schema.NullOr(Schema.Number),
});
export type LessonRow = typeof LessonRow.Type;

const NewLesson = LessonRow.mapFields(({ answers, grades, score, submittedAt, ...rest }) => rest);
const NewMistake = Mistake.mapFields(({ id, ...rest }) => ({ ...rest, messageId: Schema.Number }));
const Update = Schema.Struct({ updateId: Schema.Number, body: Schema.String });
const FollowUp = Schema.Struct({ id: Schema.Number, about: Schema.String });
const TimelineEvent = Schema.Struct({ day: Schema.String, event: Schema.String });
const Count = Schema.Struct({ n: Schema.Number });

// --- the service -----------------------------------------------------------

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  /** A query error or a row that doesn't decode is a bug, not a case to handle. */
  const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.orDie(effect);
  const exec = (statement: Effect.Effect<unknown, unknown>) => run(Effect.asVoid(statement));

  const kvRow = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Schema.Struct({ value: Schema.String }),
    execute: (key) => sql`SELECT value FROM kv WHERE key = ${key}`,
  });
  const kvGet = (key: string) => run(kvRow(key)).pipe(Effect.map(Option.map((r) => r.value)));
  const kvSet = (key: string, value: string) =>
    exec(sql`INSERT INTO kv (key, value) VALUES (${key}, ${value}) ON CONFLICT(key) DO UPDATE SET value = excluded.value`);

  const kv = {
    get: kvGet,
    set: kvSet,
    delete: (key: string) => exec(sql`DELETE FROM kv WHERE key = ${key}`),
    /** A JSON value; None when missing or when it no longer matches the schema. */
    getJson: <S extends Schema.Codec<any, string>>(key: string, schema: S) =>
      kvGet(key).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeedNone,
            onSome: (value) => Schema.decodeEffect(schema)(value).pipe(Effect.option),
          }),
        ),
      ) as Effect.Effect<Option.Option<S["Type"]>>,
    setJson: <S extends Schema.Codec<any, string>>(key: string, schema: S, value: S["Type"]) =>
      run(Schema.encodeEffect(schema)(value)).pipe(Effect.flatMap((json) => kvSet(key, json as string))),
  };

  const words = SqlSchema.findAll({ Request: Schema.Void, Result: Word, execute: () => sql`SELECT * FROM words ORDER BY id` });
  const wordById = SqlSchema.findOneOption({
    Request: Schema.Number,
    Result: Word,
    execute: (id) => sql`SELECT * FROM words WHERE id = ${id}`,
  });
  const recentMessages = SqlSchema.findAll({
    Request: Schema.Number,
    Result: Message,
    execute: (limit) => sql`SELECT * FROM messages ORDER BY id DESC LIMIT ${limit}`,
  });
  const lastBotMessageBefore = SqlSchema.findOneOption({
    Request: Schema.Number,
    Result: Message,
    execute: (id) => sql`SELECT * FROM messages WHERE role = 'bot' AND id < ${id} ORDER BY id DESC LIMIT 1`,
  });
  const unsummarized = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Message,
    execute: () => sql`SELECT * FROM messages WHERE summarized = 0 ORDER BY id`,
  });
  const addMessage = SqlSchema.findOne({
    Request: Message.mapFields(({ id, summarized, ...rest }) => rest),
    Result: Schema.Struct({ id: Schema.Number }),
    execute: (m) => sql`INSERT INTO messages ${sql.insert(m)} RETURNING id`,
  });
  const recentInitiated = SqlSchema.findAll({
    Request: Schema.Number,
    Result: Initiated,
    execute: (limit) => sql`SELECT * FROM initiated ORDER BY sent_at DESC LIMIT ${limit}`,
  });
  const initiatedById = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: Initiated,
    execute: (id) => sql`SELECT * FROM initiated WHERE id = ${id}`,
  });
  const pendingUpdates = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Update,
    execute: () => sql`SELECT update_id, body FROM inbox WHERE done_at IS NULL ORDER BY update_id`,
  });
  const dueFollowUps = SqlSchema.findAll({
    Request: Schema.Number,
    Result: FollowUp,
    execute: (now) => sql`SELECT id, about FROM followups WHERE done_at IS NULL AND due_at <= ${now} ORDER BY due_at LIMIT 2`,
  });
  const timeline = SqlSchema.findAll({
    Request: Schema.Struct({ from: Schema.String, to: Schema.String }),
    Result: TimelineEvent,
    execute: ({ from, to }) => sql`SELECT day, event FROM timeline WHERE day >= ${from} AND day <= ${to} ORDER BY day, id`,
  });
  const facts = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Schema.Struct({ fact: Schema.String }),
    execute: () => sql`SELECT fact FROM facts ORDER BY id`,
  });
  const addMistake = SqlSchema.void({ Request: NewMistake, execute: (m) => sql`INSERT INTO mistakes ${sql.insert(m)}` });
  const mistakes = SqlSchema.findAll({
    Request: Schema.Struct({ since: Schema.Number, limit: Schema.Number }),
    Result: Mistake,
    execute: ({ since, limit }) =>
      sql`SELECT id, original, correction, category, explanation, sentence, corrected_sentence, created_at
          FROM mistakes WHERE created_at >= ${since} ORDER BY created_at DESC LIMIT ${limit}`,
  });
  const patterns = SqlSchema.findAll({
    Request: Schema.Void,
    Result: Pattern,
    execute: () =>
      sql`SELECT category, state, mistakes, exercises_right, exercises_wrong FROM patterns ORDER BY mistakes DESC`,
  });
  const addLesson = SqlSchema.void({ Request: NewLesson, execute: (l) => sql`INSERT OR REPLACE INTO lessons ${sql.insert(l)}` });
  const lessons = SqlSchema.findAll({
    Request: Schema.Void,
    Result: LessonRow,
    execute: () => sql`SELECT * FROM lessons ORDER BY created_at DESC, id`,
  });
  const lesson = SqlSchema.findOneOption({
    Request: Schema.String,
    Result: LessonRow,
    execute: (id) => sql`SELECT * FROM lessons WHERE id = ${id}`,
  });
  const saveGrades = SqlSchema.void({
    Request: LessonRow.mapFields(({ id, answers, grades, score, submittedAt }) => ({ id, answers, grades, score, submittedAt })),
    execute: ({ id, ...graded }) => sql`UPDATE lessons SET ${sql.update(graded)} WHERE id = ${id}`,
  });
  const addAside = SqlSchema.void({
    Request: Aside.mapFields(({ question, answer, context, createdAt }) => ({ question, answer, context, createdAt })),
    execute: (a) => sql`INSERT INTO asides ${sql.insert(a)}`,
  });
  const asides = SqlSchema.findAll({
    Request: Schema.Number,
    Result: Aside,
    execute: (limit) => sql`SELECT * FROM asides ORDER BY id DESC LIMIT ${limit}`,
  });
  const count = SqlSchema.findOne({
    Request: Schema.Literals(["words", "messages", "mistakes"]),
    Result: Count,
    execute: (table) => sql`SELECT count(*) AS n FROM ${sql(table)}`,
  });

  return {
    kv,

    // --- inbox
    enqueue: (updateId: number, body: string, now: number) =>
      exec(sql`INSERT OR IGNORE INTO inbox (update_id, body, received_at) VALUES (${updateId}, ${body}, ${now})`),
    pendingUpdates: run(pendingUpdates(undefined)),
    markUpdateDone: (updateId: number, now: number) =>
      exec(sql`UPDATE inbox SET done_at = ${now} WHERE update_id = ${updateId}`),

    // --- messages
    addMessage: (m: {
      readonly role: Message["role"];
      readonly text: string;
      readonly telegramId: number | null;
      readonly kind: string;
      readonly targets?: ReadonlyArray<number>;
      readonly createdAt: number;
    }) => run(addMessage({ ...m, targets: m.targets ?? null })).pipe(Effect.map((r) => r.id)),
    recentMessages: (limit: number) => run(recentMessages(limit)).pipe(Effect.map((rows) => rows.reverse())),
    lastBotMessageBefore: (id: number) => run(lastBotMessageBefore(id)),
    unsummarized: run(unsummarized(undefined)),
    markSummarized: (upToId: number) => exec(sql`UPDATE messages SET summarized = 1 WHERE id <= ${upToId}`),

    // --- reply log
    recentInitiated: (limit: number) => run(recentInitiated(limit)),
    initiatedById: (id: string) => run(initiatedById(id)),
    addInitiated: (r: Pick<Initiated, "id" | "kind" | "telegramId" | "sentAt" | "status">) =>
      exec(sql`INSERT OR REPLACE INTO initiated ${sql.insert(r)}`),
    applyLogUpdate: (u: LogUpdate) =>
      exec(sql`UPDATE initiated SET
        status = ${u.status},
        answered_at = COALESCE(${u.answeredAt ?? null}, answered_at),
        latency_ms = COALESCE(${u.latencyMs ?? null}, latency_ms),
        answer_message_id = COALESCE(${u.answerMessageId ?? null}, answer_message_id)
        WHERE id = ${u.id}`),

    // --- words
    words: run(words(undefined)),
    /** Case-insensitive. SQLite's lower() only folds ASCII, so this compares in JS (č, ć, š, ž, đ). */
    wordByHr: (hr: string) =>
      run(words(undefined)).pipe(
        Effect.map((all) => {
          const key = hr.trim().toLocaleLowerCase("hr");
          return Option.fromNullishOr(all.find((w) => w.hr.toLocaleLowerCase("hr") === key));
        }),
      ),
    wordById: (id: number) => run(wordById(id)),
    addWord: (w: {
      readonly hr: string;
      readonly en: string;
      readonly topic: string | null;
      readonly source: string;
      readonly kind?: WordKind;
      readonly createdAt: number;
    }) =>
      exec(sql`INSERT OR IGNORE INTO words ${sql.insert({ ...w, hr: w.hr.trim(), en: w.en.trim(), kind: w.kind ?? wordKind(w.hr) })}`),
    /** Insert a saved word, or give an existing one this meaning and note. Returns its id. */
    saveWord: (w: { readonly hr: string; readonly en: string; readonly note: string; readonly kind: WordKind; readonly createdAt: number }) =>
      Effect.gen(function* () {
        const hr = w.hr.trim();
        yield* sql`INSERT INTO words ${sql.insert({ hr, en: w.en.trim(), note: w.note.trim(), kind: w.kind, topic: null, source: "saved", createdAt: w.createdAt })}
          ON CONFLICT(hr) DO UPDATE SET en = excluded.en, note = excluded.note, kind = excluded.kind`;
        const rows = yield* sql<{ id: number }>`SELECT id FROM words WHERE hr = ${hr}`;
        return rows[0]!.id;
      }).pipe(Effect.orDie),
    saveProgress: (id: number, p: WordProgress) =>
      exec(
        sql`UPDATE words SET ${sql.update({
          state: p.state,
          intervalDays: p.intervalDays,
          dueAt: p.dueAt,
          usedCount: p.usedCount,
          misusedCount: p.misusedCount,
          lastUsedAt: p.lastUsedAt,
          lastMisusedAt: p.lastMisusedAt,
        })} WHERE id = ${id}`,
      ),
    markTargeted: (ids: ReadonlyArray<number>, at: number) =>
      ids.length === 0 ? Effect.void : exec(sql`UPDATE words SET last_targeted_at = ${at} WHERE ${sql.in("id", ids)}`),

    // --- facts, follow-ups, timeline
    facts: run(facts(undefined)).pipe(Effect.map((rows) => rows.map((r) => r.fact))),
    addFact: (fact: string, at: number) =>
      exec(sql`INSERT OR IGNORE INTO facts (fact, created_at) VALUES (${fact}, ${at})`),
    addFollowUp: (about: string, dueAt: number) =>
      exec(sql`INSERT INTO followups (about, due_at) VALUES (${about}, ${dueAt})`),
    dueFollowUps: (now: number) => run(dueFollowUps(now)),
    finishFollowUps: (ids: ReadonlyArray<number>, at: number) =>
      ids.length === 0 ? Effect.void : exec(sql`UPDATE followups SET done_at = ${at} WHERE ${sql.in("id", ids)}`),
    timeline: (from: string, to: string) => run(timeline({ from, to })),
    addTimeline: (day: string, event: string, at: number) =>
      exec(sql`INSERT INTO timeline (day, event, created_at) VALUES (${day}, ${event}, ${at})`),

    // --- mistakes, patterns, lessons
    addMistake: (m: typeof NewMistake.Type) => run(addMistake(m)),
    mistakes: (since: number, limit = 300) => run(mistakes({ since, limit })),
    /** Delete one mistake and take it back out of its pattern's count. False when there is no such id. */
    deleteMistake: (id: number) =>
      Effect.gen(function* () {
        const rows = yield* sql<{ category: string }>`SELECT category FROM mistakes WHERE id = ${id}`;
        const row = rows[0];
        if (!row) return false;
        yield* sql`UPDATE patterns SET mistakes = max(mistakes - 1, 0) WHERE category = ${row.category}`;
        yield* sql`DELETE FROM mistakes WHERE id = ${id}`;
        return true;
      }).pipe(sql.withTransaction, Effect.orDie),
    bumpPattern: (category: string, at: number) =>
      exec(sql`INSERT INTO patterns (category, state, mistakes, updated_at) VALUES (${category}, 'shaky', 1, ${at})
        ON CONFLICT(category) DO UPDATE SET mistakes = mistakes + 1, state = 'shaky', updated_at = excluded.updated_at`),
    patterns: run(patterns(undefined)),
    gradePattern: (category: string, right: number, wrong: number, state: WordState, at: number) =>
      exec(sql`INSERT INTO patterns (category, state, mistakes, exercises_right, exercises_wrong, updated_at)
        VALUES (${category}, ${state}, 0, ${right}, ${wrong}, ${at})
        ON CONFLICT(category) DO UPDATE SET state = excluded.state,
          exercises_right = exercises_right + excluded.exercises_right,
          exercises_wrong = exercises_wrong + excluded.exercises_wrong,
          updated_at = excluded.updated_at`),
    addLesson: (l: typeof NewLesson.Type) => run(addLesson(l)),
    lessons: run(lessons(undefined)),
    lesson: (id: string) => run(lesson(id)),
    saveGrades: (g: Pick<LessonRow, "id" | "answers" | "grades" | "score" | "submittedAt">) => run(saveGrades(g)),
    addAside: (a: Omit<Aside, "id">) => run(addAside(a)),
    asides: (limit = 200) => run(asides(limit)),
    count: (table: "words" | "messages" | "mistakes") => run(count(table)).pipe(Effect.map((r) => r.n)),
  };
});

export class Db extends Context.Service<Db, Effect.Success<typeof make>>()("razgovor/Db") {
  static readonly make = make;
  static readonly layer = Layer.effect(Db, make);
}
