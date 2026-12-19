import * as SqliteClient from "@effect/sql-sqlite-node/SqliteClient";
import { applyUse, freshProgress } from "@razgovor/domain/words";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Db, transforms } from "../src/Db.ts";

const dir = new URL("../migrations/", import.meta.url);
const migration = readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .sort()
  .map((f) => readFileSync(new URL(f, dir), "utf8"))
  .join(";\n");

const TestDb = Layer.effect(
  Db,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const statement of migration.split(/;\s*$/m).map((s) => s.trim()).filter(Boolean)) {
      yield* sql.unsafe(statement);
    }
    return yield* Db.make;
  }),
).pipe(Layer.provide(SqliteClient.layer({ filename: ":memory:", ...transforms })));

const run = <A, E>(effect: Effect.Effect<A, E, Db>) => Effect.runPromise(effect.pipe(Effect.provide(TestDb)));

describe("migrations", () => {
  it("0003 marks existing multi-word entries as phrases, but not reflexive verbs", () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
        const apply = (f: string) =>
          Effect.forEach(
            readFileSync(new URL(f, dir), "utf8").split(/;\s*$/m).map((s) => s.trim()).filter(Boolean),
            (statement) => sql.unsafe(statement),
          );
        for (const f of files.filter((f) => f < "0003")) yield* apply(f);
        for (const hr of ["kuća", "bojati se", "Dobar tek!", "nema veze", "ne brini se"]) {
          yield* sql`INSERT INTO words (hr, en, source, created_at) VALUES (${hr}, 'x', 'seed', 1)`;
        }
        yield* apply(files.find((f) => f.startsWith("0003"))!);
        const rows = yield* sql<{ hr: string; kind: string }>`SELECT hr, kind FROM words ORDER BY id`;
        expect(Object.fromEntries(rows.map((r) => [r.hr, r.kind]))).toEqual({
          kuća: "word",
          "bojati se": "word",
          "Dobar tek!": "phrase",
          "nema veze": "phrase",
          "ne brini se": "phrase",
        });
      }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:", ...transforms }))),
    ));
});

describe("Db", () => {
  it("round-trips words through the row schema", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.addWord({ hr: " kuća ", en: "house", topic: "home", source: "seed", createdAt: 1 });
        yield* db.addWord({ hr: "kuća", en: "duplicate", topic: null, source: "seed", createdAt: 2 });
        const [word] = yield* db.words;
        expect(word).toMatchObject({ hr: "kuća", en: "house", state: "new", dueAt: null, usedCount: 0 });
        const next = applyUse({ ...freshProgress }, true, 1000);
        yield* db.saveProgress(word!.id, next);
        yield* db.markTargeted([word!.id], 2000);
        const saved = Option.getOrThrow(yield* db.wordByHr("KUĆA"));
        expect(saved).toMatchObject({ state: next.state, usedCount: 1, lastTargetedAt: 2000 });
      }),
    ));

  it("deletes a mistake and takes it out of its pattern's count", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const mistake = { messageId: 1, original: "a", correction: "b", explanation: "x", sentence: "a", correctedSentence: "b" };
        yield* db.addMistake({ ...mistake, category: "spelling", createdAt: 1 });
        yield* db.bumpPattern("spelling", 1);
        yield* db.addMistake({ ...mistake, category: "case", createdAt: 2 });
        yield* db.bumpPattern("case", 2);
        const [newest, oldest] = yield* db.mistakes(0);
        expect(yield* db.deleteMistake(oldest!.id)).toBe(true);
        expect(yield* db.deleteMistake(oldest!.id)).toBe(false);
        expect((yield* db.mistakes(0)).map((m) => m.id)).toEqual([newest!.id]);
        const counts = Object.fromEntries((yield* db.patterns).map((p) => [p.category, p.mistakes]));
        expect(counts).toEqual({ spelling: 0, case: 1 });
      }),
    ));

  it("saves a phrase with its note, and updates it when saved again", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.addWord({ hr: "vrijeme", en: "time", topic: null, source: "seed", createdAt: 1 });
        const a = yield* db.saveWord({ hr: "ovakvo vrijeme", en: "such weather", note: "n.", kind: "phrase", createdAt: 2 });
        const b = yield* db.saveWord({ hr: " ovakvo vrijeme ", en: "this kind of weather", note: "neuter", kind: "phrase", createdAt: 3 });
        expect(b).toBe(a);
        expect(Option.getOrThrow(yield* db.wordById(a))).toMatchObject({
          en: "this kind of weather",
          note: "neuter",
          source: "saved",
          kind: "phrase",
          state: "new",
        });
        expect(Option.getOrThrow(yield* db.wordByHr("vrijeme"))).toMatchObject({ note: null, kind: "word" });
      }),
    ));

  it("logs asides, newest first", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.addAside({ question: "vjetra?", answer: "vjetar, gen. vjetra", context: "ima vjetra", createdAt: 1 });
        yield* db.addAside({ question: "kod mene?", answer: "where I am", context: null, createdAt: 2 });
        expect((yield* db.asides()).map((a) => [a.question, a.context])).toEqual([
          ["kod mene?", null],
          ["vjetra?", "ima vjetra"],
        ]);
      }),
    ));

  it("stores message targets as JSON and returns the id", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const a = yield* db.addMessage({ role: "user", text: "Bok", telegramId: 10, kind: "chat", createdAt: 1 });
        const b = yield* db.addMessage({ role: "bot", text: "Bok!", telegramId: 11, kind: "chat", targets: [3, 4], createdAt: 2 });
        expect(b).toBe(a + 1);
        const messages = yield* db.recentMessages(10);
        expect(messages.map((m) => m.targets)).toEqual([null, [3, 4]]);
        expect(Option.getOrThrow(yield* db.lastBotMessageBefore(b + 1)).text).toBe("Bok!");
      }),
    ));

  it("applies reply-log updates without clearing earlier answers", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.addInitiated({ id: "d#0", kind: "opener", telegramId: 5, sentAt: 100, status: "pending" });
        yield* db.applyLogUpdate({ id: "d#0", status: "answered", answeredAt: 400, latencyMs: 300, answerMessageId: 6 });
        yield* db.applyLogUpdate({ id: "d#0", status: "answered" });
        expect(Option.getOrThrow(yield* db.initiatedById("d#0"))).toMatchObject({
          status: "answered",
          answeredAt: 400,
          latencyMs: 300,
          answerMessageId: 6,
        });
      }),
    ));

  it("decodes lesson JSON columns and saves grades", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        yield* db.addLesson({
          id: "w-case",
          week: "2026-12-14",
          category: "case",
          title: "Lokativ",
          explanation: "…",
          sentences: [{ original: "u Zagreb", corrected: "u Zagrebu" }],
          exercises: [{ kind: "cloze", prompt: "u ___", answer: "Zagrebu" }],
          createdAt: 1,
        });
        yield* db.saveGrades({ id: "w-case", answers: ["Zagrebu"], grades: [{ correct: true, feedback: "" }], score: 1, submittedAt: 2 });
        const lesson = Option.getOrThrow(yield* db.lesson("w-case"));
        expect(lesson.exercises[0]!.answer).toBe("Zagrebu");
        expect(lesson.grades).toEqual([{ correct: true, feedback: "" }]);
        expect(lesson.score).toBe(1);
      }),
    ));

  it("keeps settings in kv, with JSON values checked by a schema", () =>
    run(
      Effect.gen(function* () {
        const db = yield* Db;
        const Topics = Schema.fromJsonString(Schema.Array(Schema.String));
        yield* db.kv.setJson("topics", Topics, ["food"]);
        expect(yield* db.kv.getJson("topics", Topics)).toEqual(Option.some(["food"]));
        yield* db.kv.set("topics", "not json");
        expect(yield* db.kv.getJson("topics", Topics)).toEqual(Option.none());
        yield* db.kv.delete("topics");
        expect(yield* db.kv.get("topics")).toEqual(Option.none());
      }),
    ));
});
