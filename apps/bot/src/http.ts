/**
 * The Bot Worker's public routes: the Telegram webhook and the admin
 * endpoints for my scripts (bearer `ADMIN_TOKEN`). `infra/src/Bot.ts` serves
 * them and supplies `RazgovorClient`, a stub for the Durable Object.
 */
import * as Tg from "@razgovor/telegram";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { Razgovor } from "./Razgovor.ts";

/** Razgovor's methods as seen through an RPC stub: same values, any transport error. */
export type Client = {
  readonly [K in keyof Razgovor]: Razgovor[K] extends (...args: infer A) => Effect.Effect<infer S, any, any>
    ? (...args: A) => Effect.Effect<S, unknown>
    : never;
};

export class RazgovorClient extends Context.Service<RazgovorClient, Client>()("razgovor/RazgovorClient") {}

/** Read when the Worker is constructed, so Alchemy binds the values. */
export const config = Config.all({
  webhookSecret: Config.Redacted("TELEGRAM_WEBHOOK_SECRET"),
  adminToken: Config.Redacted("ADMIN_TOKEN"),
  botToken: Config.Redacted("TELEGRAM_BOT_TOKEN"),
  telegramApi: Config.String("TELEGRAM_API").pipe(Config.withDefault("https://api.telegram.org")),
});
export type HttpConfig = Config.Success<typeof config>;

const sha256 = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((b) => new Uint8Array(b)),
  );

/** Constant-time comparison (hash both sides first so lengths match). */
export const sameSecret = (given: string | undefined, expected: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const secret = Redacted.value(expected);
    if (!given || !secret) return false;
    const [a, b] = [yield* sha256(given), yield* sha256(secret)];
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!;
    return diff === 0;
  });

const json = (body: unknown, status = 200) => HttpServerResponse.json(body, { status }).pipe(Effect.orDie);
const unauthorized = json({ error: "unauthorized" }, 401);
const body = HttpServerRequest.HttpServerRequest.pipe(
  Effect.flatMap((request) => request.text),
  Effect.orElseSucceed(() => ""),
);

export const routes = (c: HttpConfig) => {
  /** Admin routes need `Authorization: Bearer <ADMIN_TOKEN>`. */
  const admin = <E, R>(handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const token = request.headers["authorization"]?.replace(/^Bearer\s+/i, "");
      return (yield* sameSecret(token, c.adminToken)) ? yield* handler : yield* unauthorized;
    });

  const setWebhook = (base: string) =>
    Effect.gen(function* () {
      const telegram = yield* Tg.Telegram.pipe(
        Effect.provide(Tg.layer({ token: c.botToken, chatId: 0, apiUrl: c.telegramApi })),
        Effect.provide(FetchHttpClient.layer),
      );
      return yield* telegram.call("setWebhook", {
        url: `${base.replace(/\/$/, "")}/telegram`,
        secret_token: Redacted.value(c.webhookSecret),
        allowed_updates: ["message", "callback_query"],
        drop_pending_updates: false,
      });
    });

  return Layer.mergeAll(
    HttpRouter.add(
      "POST",
      "/telegram",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const secret = request.headers["x-telegram-bot-api-secret-token"];
        if (!(yield* sameSecret(secret, c.webhookSecret))) return yield* unauthorized;
        yield* (yield* RazgovorClient).enqueue(yield* body);
        return yield* json({ ok: true });
      }),
    ),
    HttpRouter.add(
      "GET",
      "/admin/status",
      admin(RazgovorClient.use((r) => r.status()).pipe(Effect.flatMap((s) => json(s)))),
    ),
    HttpRouter.add(
      "POST",
      "/admin/credentials",
      admin(Effect.flatMap(body, (b) => RazgovorClient.use((r) => r.setCredentials(b))).pipe(Effect.flatMap((r) => json(r)))),
    ),
    HttpRouter.add(
      "POST",
      "/admin/consent",
      admin(Effect.flatMap(body, (b) => RazgovorClient.use((r) => r.setConsent(b.trim() !== "off"))).pipe(Effect.flatMap((r) => json(r)))),
    ),
    HttpRouter.add(
      "POST",
      "/admin/level",
      admin(Effect.flatMap(body, (b) => RazgovorClient.use((r) => r.setLevel(b))).pipe(Effect.flatMap((r) => json(r, r.ok ? 200 : 400)))),
    ),
    HttpRouter.add(
      "GET",
      "/admin/mistakes",
      admin(RazgovorClient.use((r) => r.mistakes()).pipe(Effect.flatMap((m) => json(m)))),
    ),
    HttpRouter.add("GET", "/admin/asides", admin(RazgovorClient.use((r) => r.asides()).pipe(Effect.flatMap((a) => json(a))))),
    HttpRouter.add("GET", "/admin/vocab", admin(RazgovorClient.use((r) => r.vocab()).pipe(Effect.flatMap((v) => json(v))))),
    HttpRouter.add(
      "DELETE",
      "/admin/mistakes/:id",
      admin(
        Effect.gen(function* () {
          const id = Number((yield* HttpRouter.params).id);
          if (!Number.isSafeInteger(id) || id <= 0) return yield* json({ ok: false, error: "bad id" }, 400);
          const result = yield* RazgovorClient.use((r) => r.deleteMistake(id));
          return yield* json(result, result.ok ? 200 : 404);
        }),
      ),
    ),
    HttpRouter.add("POST", "/admin/tick", admin(RazgovorClient.use((r) => r.tick()).pipe(Effect.andThen(json({ ok: true }))))),
    HttpRouter.add("POST", "/admin/opener", admin(RazgovorClient.use((r) => r.openerNow()).pipe(Effect.andThen(json({ ok: true }))))),
    HttpRouter.add(
      "POST",
      "/admin/lessons",
      admin(RazgovorClient.use((r) => r.buildLessonsNow()).pipe(Effect.flatMap((r) => json(r)))),
    ),
    HttpRouter.add(
      "POST",
      "/admin/webhook",
      admin(
        Effect.gen(function* () {
          // Point Telegram at this Worker (or at the URL in the body).
          const request = yield* HttpServerRequest.HttpServerRequest;
          const base = (yield* body).trim() || `https://${request.headers["host"]}`;
          return yield* setWebhook(base).pipe(
            Effect.matchEffect({
              onFailure: (error) => json({ ok: false, error: error.description }, 502),
              onSuccess: () => json({ ok: true }),
            }),
          );
        }),
      ),
    ),
  );
};
