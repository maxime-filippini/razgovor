/**
 * The public Worker: Telegram webhook, admin endpoints for my scripts, the
 * hourly cron, and an RPC `api` for the web app Worker (which sits behind
 * Cloudflare Access). It hosts the Razgovor Durable Object.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import { Razgovor } from "./Razgovor.ts";
import * as Tg from "./telegram.ts";

/** What the web app may ask for. */
export type ApiRequest =
  | { readonly op: "mistakes" }
  | { readonly op: "lessons" }
  | { readonly op: "lesson"; readonly id: string }
  | { readonly op: "submitLesson"; readonly id: string; readonly answers: ReadonlyArray<string> }
  | { readonly op: "vocab" };

const sha256 = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((b) => new Uint8Array(b)),
  );

/** Constant-time comparison (hash both sides first so lengths match). */
const sameSecret = (given: string | undefined, expected: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const secret = Redacted.value(expected);
    if (!given || !secret) return false;
    const [a, b] = [yield* sha256(given), yield* sha256(secret)];
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
    return diff === 0;
  });

const json = (body: unknown, status = 200) => HttpServerResponse.json(body, { status });

export default class Bot extends Cloudflare.Worker<Bot>()(
  "Bot",
  { main: import.meta.url },
  Effect.gen(function* () {
    const razgovor = yield* Razgovor;
    const { webhookSecret, adminToken, botToken, telegramApi } = yield* Config.all({
      webhookSecret: Config.Redacted("TELEGRAM_WEBHOOK_SECRET"),
      adminToken: Config.Redacted("ADMIN_TOKEN"),
      botToken: Config.Redacted("TELEGRAM_BOT_TOKEN"),
      telegramApi: Config.String("TELEGRAM_API").pipe(Config.withDefault("https://api.telegram.org")),
    }).pipe(Effect.orDie);
    const object = () => razgovor.getByName("main");

    yield* Cloudflare.Workers.cron("0 * * * *", () => object().tick());

    const admin = (path: string, request: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        const auth = request.headers["authorization"]?.replace(/^Bearer\s+/i, "");
        if (!(yield* sameSecret(auth, adminToken))) return yield* json({ error: "unauthorized" }, 401);
        const body = request.method === "POST" ? yield* request.text.pipe(Effect.orElseSucceed(() => "")) : "";
        switch (`${request.method} ${path}`) {
          case "GET /admin/status":
            return yield* json(yield* object().status());
          case "POST /admin/credentials":
            return yield* json(yield* object().setCredentials(body));
          case "POST /admin/consent":
            return yield* json(yield* object().setConsent(body.trim() !== "off"));
          case "POST /admin/tick":
            yield* object().tick();
            return yield* json({ ok: true });
          case "POST /admin/opener":
            yield* object().openerNow();
            return yield* json({ ok: true });
          case "POST /admin/lessons":
            return yield* json(yield* object().buildLessonsNow());
          case "POST /admin/webhook": {
            // Point Telegram at this Worker (or at the URL in the body).
            const base = body.trim() || `https://${request.headers["host"]}`;
            const telegram = yield* Tg.Telegram.pipe(
              Effect.provide(Tg.layer({ token: botToken, chatId: 0, apiUrl: telegramApi })),
              Effect.provide(FetchHttpClient.layer),
            );
            const result = yield* telegram
              .call("setWebhook", {
                url: `${String(base).replace(/\/$/, "")}/telegram`,
                secret_token: Redacted.value(webhookSecret),
                allowed_updates: ["message", "callback_query"],
                drop_pending_updates: false,
              })
              .pipe(Effect.result);
            return yield* result._tag === "Success"
              ? json({ ok: true })
              : json({ ok: false, error: result.failure.description }, 502);
          }
          default:
            return yield* json({ error: "not found" }, 404);
        }
      });

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const path = new URL(request.url, "http://internal").pathname;
        if (path === "/telegram" && request.method === "POST") {
          const secret = request.headers["x-telegram-bot-api-secret-token"];
          if (!(yield* sameSecret(secret, webhookSecret))) return yield* json({ error: "unauthorized" }, 401);
          const body = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
          yield* object().enqueue(body).pipe(Effect.orDie);
          return yield* json({ ok: true });
        }
        if (path.startsWith("/admin/")) return yield* admin(path, request);
        return yield* json({ error: "not found" }, 404);
      }).pipe(Effect.catchCause((cause) => Effect.logError("request failed", cause).pipe(Effect.andThen(json({ error: "internal" }, 500))))),

      /** For the web app Worker (service binding). */
      api: (request: ApiRequest) =>
        Effect.gen(function* () {
          const o = object();
          switch (request.op) {
            case "mistakes":
              return (yield* o.mistakes()) as unknown;
            case "lessons":
              return (yield* o.lessons()) as unknown;
            case "lesson":
              return (yield* o.lesson(request.id)) as unknown;
            case "submitLesson":
              return (yield* o.submitLesson(request.id, request.answers)) as unknown;
            case "vocab":
              return (yield* o.vocab()) as unknown;
          }
        }),
    };
  }).pipe(Effect.provide(Cloudflare.Workers.CronEventSourceLive)),
) {}
