/**
 * The one Durable Object, hosting `@razgovor/bot`'s Razgovor. This file is
 * only the Cloudflare side: the SQLite storage (through Effect SQL),
 * migrations, durable callbacks for scheduling, and `blockConcurrencyWhile`
 * for the token refresh. Effect-native (Alchemy) rather than the Agents SDK:
 * see docs/SPEC.md, "Runtime".
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient";
import * as App from "@razgovor/bot/Razgovor";
import { Db, transforms } from "@razgovor/db/Db";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export class Razgovor extends Cloudflare.DurableObject<Razgovor>()(
  "Razgovor",
  Effect.gen(function* () {
    const migrations = yield* Cloudflare.SqlMigrations("../packages/db/migrations");
    const config = yield* App.config.pipe(Effect.orDie);

    return Effect.gen(function* () {
      const state = yield* Cloudflare.DurableObjectState;
      yield* migrations.apply().pipe(Effect.orDie);
      const db = yield* Layer.build(
        Db.layer.pipe(Layer.provide(SqliteClient.layer({ storage: state.raw.storage, ...transforms }))),
      );

      return yield* App.make<Alchemy.Callbacks | Alchemy.RuntimeContext, Alchemy.RuntimeContext>({
        config,
        exclusive: (effect) => state.blockConcurrencyWhile(() => effect),
        scheduler: (handlers) =>
          Effect.gen(function* () {
            const inbox = yield* Alchemy.makeCallback("inbox", () => handlers.inbox);
            const slot = yield* Alchemy.makeCallback("slot", ({ id }: { id: string }) => handlers.slot(id));
            const lessons = yield* Alchemy.makeCallback("lessons", ({ week }: { week: string }) => handlers.lessons(week));
            return {
              // Payloads must be JSON, so `null` rather than `undefined`.
              inbox: inbox.schedule("inbox", { after: 0, payload: null }).pipe(Effect.orDie),
              slot: (id, at) => slot.schedule(id, { at: new Date(at), payload: { id } }).pipe(Effect.orDie),
              lessons: (week, at) =>
                lessons.schedule(`lessons-${week}`, { at: new Date(at), payload: { week } }).pipe(Effect.orDie),
            };
          }),
      }).pipe(Effect.provide(db));
    }).pipe(Effect.provide(Cloudflare.DurableObjectCallbacks));
  }),
) {}
