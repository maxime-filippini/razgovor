/** SQL access over the Durable Object's SQLite (see migrations/0001_init.sql). */
import type { SqlStorage, SqlStorageValue } from "alchemy/Workers/Workerd/DurableObjectStorage";
import * as Effect from "effect/Effect";
import type { Initiated, LogUpdate } from "./domain/replyLog.ts";
import type { TargetCandidate } from "./domain/targets.ts";
import type { WordProgress, WordState } from "./domain/words.ts";

type Row = Record<string, SqlStorageValue>;

export type WordRow = {
  id: number;
  hr: string;
  en: string;
  topic: string | null;
  source: string;
  state: WordState;
  interval_days: number;
  due_at: number | null;
  used_count: number;
  misused_count: number;
  last_used_at: number | null;
  last_misused_at: number | null;
  last_targeted_at: number | null;
  created_at: number;
};

export type Word = TargetCandidate &
  WordProgress & { readonly en: string; readonly source: string; readonly createdAt: number };

export const toWord = (r: WordRow): Word => ({
  id: r.id,
  hr: r.hr,
  en: r.en,
  topic: r.topic,
  source: r.source,
  state: r.state,
  intervalDays: r.interval_days,
  dueAt: r.due_at,
  usedCount: r.used_count,
  misusedCount: r.misused_count,
  lastUsedAt: r.last_used_at,
  lastMisusedAt: r.last_misused_at,
  lastTargetedAt: r.last_targeted_at,
  createdAt: r.created_at,
});

export type MessageRow = {
  id: number;
  role: "user" | "bot";
  text: string;
  telegram_id: number | null;
  kind: string;
  targets: string | null;
  created_at: number;
  summarized: number;
};

export type InitiatedRow = {
  id: string;
  kind: string;
  telegram_id: number | null;
  sent_at: number;
  answered_at: number | null;
  latency_ms: number | null;
  answer_message_id: number | null;
  status: Initiated["status"];
};

export type MistakeRow = {
  id: number;
  message_id: number;
  original: string;
  correction: string;
  category: string;
  explanation: string;
  sentence: string;
  corrected_sentence: string;
  created_at: number;
};

export type LessonRow = {
  id: string;
  week: string;
  category: string;
  title: string;
  explanation: string;
  sentences: string;
  exercises: string;
  answers: string | null;
  grades: string | null;
  score: number | null;
  created_at: number;
  submitted_at: number | null;
};

export const makeDb = (sql: SqlStorage) => {
  const all = <T extends Row>(query: string, ...bindings: Array<unknown>) =>
    sql.exec<T>(query, ...bindings).pipe(Effect.flatMap((cursor) => cursor.toArray()));
  const first = <T extends Row>(query: string, ...bindings: Array<unknown>) =>
    all<T>(query, ...bindings).pipe(Effect.map((rows) => rows[0]));
  const run = (query: string, ...bindings: Array<unknown>) => sql.exec(query, ...bindings).pipe(Effect.asVoid);

  const kv = {
    get: (key: string) =>
      first<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).pipe(Effect.map((r) => r?.value)),
    getJson: <A>(key: string) =>
      first<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).pipe(
        Effect.map((r) => (r ? (JSON.parse(r.value) as A) : undefined)),
      ),
    set: (key: string, value: string) =>
      run("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value),
    setJson: (key: string, value: unknown) =>
      run(
        "INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        key,
        JSON.stringify(value),
      ),
    delete: (key: string) => run("DELETE FROM kv WHERE key = ?", key),
  };

  return {
    all,
    first,
    run,
    kv,

    // --- inbox
    enqueue: (updateId: number, body: string, now: number) =>
      run("INSERT OR IGNORE INTO inbox (update_id, body, received_at) VALUES (?, ?, ?)", updateId, body, now),
    pendingUpdates: () =>
      all<{ update_id: number; body: string }>(
        "SELECT update_id, body FROM inbox WHERE done_at IS NULL ORDER BY update_id",
      ),
    markUpdateDone: (updateId: number, now: number) =>
      run("UPDATE inbox SET done_at = ? WHERE update_id = ?", now, updateId),

    // --- messages
    addMessage: (m: {
      role: "user" | "bot";
      text: string;
      telegramId: number | null;
      kind: string;
      targets?: ReadonlyArray<number>;
      at: number;
    }) =>
      first<{ id: number }>(
        "INSERT INTO messages (role, text, telegram_id, kind, targets, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
        m.role,
        m.text,
        m.telegramId,
        m.kind,
        m.targets ? JSON.stringify(m.targets) : null,
        m.at,
      ).pipe(Effect.map((r) => r!.id)),
    recentMessages: (limit: number) =>
      all<MessageRow>("SELECT * FROM messages ORDER BY id DESC LIMIT ?", limit).pipe(
        Effect.map((rows) => rows.reverse()),
      ),
    lastBotMessageBefore: (id: number) =>
      first<MessageRow>("SELECT * FROM messages WHERE role = 'bot' AND id < ? ORDER BY id DESC LIMIT 1", id),
    unsummarized: () => all<MessageRow>("SELECT * FROM messages WHERE summarized = 0 ORDER BY id"),
    markSummarized: (upToId: number) => run("UPDATE messages SET summarized = 1 WHERE id <= ?", upToId),

    // --- reply log
    recentInitiated: (limit: number) =>
      all<InitiatedRow>("SELECT * FROM initiated ORDER BY sent_at DESC LIMIT ?", limit),
    addInitiated: (r: { id: string; kind: string; telegramId: number | null; at: number; status: Initiated["status"] }) =>
      run(
        "INSERT OR REPLACE INTO initiated (id, kind, telegram_id, sent_at, status) VALUES (?, ?, ?, ?, ?)",
        r.id,
        r.kind,
        r.telegramId,
        r.at,
        r.status,
      ),
    applyLogUpdate: (u: LogUpdate) =>
      run(
        "UPDATE initiated SET status = ?, answered_at = COALESCE(?, answered_at), latency_ms = COALESCE(?, latency_ms), answer_message_id = COALESCE(?, answer_message_id) WHERE id = ?",
        u.status,
        u.answeredAt ?? null,
        u.latencyMs ?? null,
        u.answerMessageId ?? null,
        u.id,
      ),

    // --- words
    words: () => all<WordRow>("SELECT * FROM words ORDER BY id").pipe(Effect.map((rows) => rows.map(toWord))),
    wordByHr: (hr: string) =>
      first<WordRow>("SELECT * FROM words WHERE lower(hr) = lower(?)", hr.trim()).pipe(
        Effect.map((r) => (r ? toWord(r) : undefined)),
      ),
    wordById: (id: number) =>
      first<WordRow>("SELECT * FROM words WHERE id = ?", id).pipe(Effect.map((r) => (r ? toWord(r) : undefined))),
    addWord: (w: { hr: string; en: string; topic: string | null; source: string; at: number }) =>
      run(
        "INSERT OR IGNORE INTO words (hr, en, topic, source, created_at) VALUES (?, ?, ?, ?, ?)",
        w.hr.trim(),
        w.en.trim(),
        w.topic,
        w.source,
        w.at,
      ),
    saveProgress: (id: number, p: WordProgress) =>
      run(
        "UPDATE words SET state = ?, interval_days = ?, due_at = ?, used_count = ?, misused_count = ?, last_used_at = ?, last_misused_at = ? WHERE id = ?",
        p.state,
        p.intervalDays,
        p.dueAt,
        p.usedCount,
        p.misusedCount,
        p.lastUsedAt,
        p.lastMisusedAt,
        id,
      ),
    markTargeted: (ids: ReadonlyArray<number>, at: number) =>
      ids.length === 0
        ? Effect.void
        : run(`UPDATE words SET last_targeted_at = ? WHERE id IN (${ids.map(() => "?").join(",")})`, at, ...ids),

    // --- facts, follow-ups, timeline
    facts: () => all<{ fact: string }>("SELECT fact FROM facts ORDER BY id").pipe(Effect.map((r) => r.map((x) => x.fact))),
    addFact: (fact: string, at: number) => run("INSERT OR IGNORE INTO facts (fact, created_at) VALUES (?, ?)", fact, at),
    addFollowUp: (about: string, dueAt: number) => run("INSERT INTO followups (about, due_at) VALUES (?, ?)", about, dueAt),
    dueFollowUps: (now: number) =>
      all<{ id: number; about: string }>(
        "SELECT id, about FROM followups WHERE done_at IS NULL AND due_at <= ? ORDER BY due_at LIMIT 2",
        now,
      ),
    finishFollowUps: (ids: ReadonlyArray<number>, at: number) =>
      ids.length === 0
        ? Effect.void
        : run(`UPDATE followups SET done_at = ? WHERE id IN (${ids.map(() => "?").join(",")})`, at, ...ids),
    timeline: (from: string, to: string) =>
      all<{ day: string; event: string }>(
        "SELECT day, event FROM timeline WHERE day >= ? AND day <= ? ORDER BY day, id",
        from,
        to,
      ),
    addTimeline: (day: string, event: string, at: number) =>
      run("INSERT INTO timeline (day, event, created_at) VALUES (?, ?, ?)", day, event, at),

    // --- mistakes, patterns, lessons
    addMistake: (m: Omit<MistakeRow, "id">) =>
      run(
        "INSERT INTO mistakes (message_id, original, correction, category, explanation, sentence, corrected_sentence, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        m.message_id,
        m.original,
        m.correction,
        m.category,
        m.explanation,
        m.sentence,
        m.corrected_sentence,
        m.created_at,
      ),
    mistakesSince: (since: number) =>
      all<MistakeRow>("SELECT * FROM mistakes WHERE created_at >= ? ORDER BY created_at DESC", since),
    bumpPattern: (category: string, at: number) =>
      run(
        "INSERT INTO patterns (category, state, mistakes, updated_at) VALUES (?, 'shaky', 1, ?) ON CONFLICT(category) DO UPDATE SET mistakes = mistakes + 1, state = 'shaky', updated_at = excluded.updated_at",
        category,
        at,
      ),
    patterns: () =>
      all<{ category: string; state: WordState; mistakes: number; exercises_right: number; exercises_wrong: number }>(
        "SELECT category, state, mistakes, exercises_right, exercises_wrong FROM patterns ORDER BY mistakes DESC",
      ),
    gradePattern: (category: string, right: number, wrong: number, state: WordState, at: number) =>
      run(
        "INSERT INTO patterns (category, state, mistakes, exercises_right, exercises_wrong, updated_at) VALUES (?, ?, 0, ?, ?, ?) ON CONFLICT(category) DO UPDATE SET state = excluded.state, exercises_right = exercises_right + excluded.exercises_right, exercises_wrong = exercises_wrong + excluded.exercises_wrong, updated_at = excluded.updated_at",
        category,
        state,
        right,
        wrong,
        at,
      ),
    addLesson: (l: Omit<LessonRow, "answers" | "grades" | "score" | "submitted_at">) =>
      run(
        "INSERT OR REPLACE INTO lessons (id, week, category, title, explanation, sentences, exercises, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        l.id,
        l.week,
        l.category,
        l.title,
        l.explanation,
        l.sentences,
        l.exercises,
        l.created_at,
      ),
    lessons: () => all<LessonRow>("SELECT * FROM lessons ORDER BY created_at DESC, id"),
    lesson: (id: string) => first<LessonRow>("SELECT * FROM lessons WHERE id = ?", id),
    saveGrades: (id: string, answers: string, grades: string, score: number, at: number) =>
      run(
        "UPDATE lessons SET answers = ?, grades = ?, score = ?, submitted_at = ? WHERE id = ?",
        answers,
        grades,
        score,
        at,
        id,
      ),
  };
};

export type Db = ReturnType<typeof makeDb>;
