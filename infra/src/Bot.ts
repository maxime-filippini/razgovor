/**
 * The public Worker: serves `@razgovor/bot`'s routes (Telegram webhook, admin
 * endpoints), runs the hourly cron, and exposes the web app's data as RPC
 * methods for the App Worker (which sits behind Cloudflare Access). It hosts
 * the Razgovor Durable Object.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Http from "@razgovor/bot/http";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as HttpServerError from "effect/http/HttpServerError";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRespondable from "effect/http/HttpServerRespondable";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import { Razgovor } from "./Razgovor.ts";

export default class Bot extends Cloudflare.Worker<Bot>()(
  "Bot",
  // BOT_DOMAIN (optional, from .env) attaches a custom domain; workers.dev stays on.
  Config.option(Config.String("BOT_DOMAIN")).pipe(
    Effect.map((domain) => ({ main: import.meta.url, ...Option.match(domain, { onNone: () => ({}), onSome: (name) => ({ domain: name }) }) })),
  ),
  Effect.gen(function* () {
    const razgovor = yield* Razgovor;
    const config = yield* Http.config.pipe(Effect.orDie);
    const object = () => razgovor.getByName("main");

    yield* Cloudflare.Workers.cron("0 * * * *", () => object().tick());

    // Each call gets a fresh stub, as a stub is bound to the request that made it.
    const client = new Proxy({} as Http.Client, {
      get: (_, method: keyof Http.Client) => (...args: Array<never>) => (object()[method] as Function)(...args),
    });

    const fetch = yield* HttpRouter.toHttpEffect(Http.routes(config));

    return {
      fetch: fetch.pipe(
        Effect.provideService(Http.RazgovorClient, client),
        Effect.catchCause((cause) => {
          // Router errors answer for themselves (RouteNotFound -> 404); anything else is a 500.
          const error = Cause.squash(cause);
          if (HttpServerError.isHttpServerError(error)) return HttpServerRespondable.toResponse(error);
          return Effect.logError("request failed", cause).pipe(
            Effect.andThen(HttpServerResponse.json({ error: "internal" }, { status: 500 })),
            Effect.orDie,
          );
        }),
      ),

      // For the App Worker (service binding). Values must survive structured clone.
      mistakes: () => object().mistakes(),
      lessons: () => object().lessons(),
      lesson: (id: string) => object().lesson(id),
      submitLesson: (id: string, answers: ReadonlyArray<string>) => object().submitLesson(id, answers),
      vocab: () => object().vocab(),
      asides: () => object().asides(),
    };
  }).pipe(Effect.provide(Cloudflare.Workers.CronEventSourceLive)),
) {}
