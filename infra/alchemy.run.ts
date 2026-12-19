/**
 * Razgovor's infrastructure (Alchemy v2). Values come from `.env`
 * (see `.env.example`); nothing secret or personal is committed.
 *
 * - Bot: public Worker (Telegram webhook, admin endpoints, cron) hosting the
 *   Razgovor Durable Object.
 * - App: the Effect UI web app behind Cloudflare Access, calling Bot over a
 *   service binding.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import Bot from "./src/Bot.ts";

export default Alchemy.Stack(
  "Razgovor",
  {
    providers: Cloudflare.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const accessEmail = yield* Config.String("ACCESS_EMAIL");
    const bot = yield* Bot;
    // Declared here (not inline on App) so the Worker can verify Access JWTs against its `aud`.
    const access = yield* Cloudflare.Access.Application("AppAccess", {
      type: "self_hosted",
      name: "Razgovor",
      policies: [{ decision: "allow", include: [{ email: accessEmail }] }],
    });
    const app = yield* Cloudflare.Website.EffectUI("App", {
      rootDir: "../apps/web",
      main: "src/worker.ts",
      env: {
        BOT: bot,
        ACCESS_EMAIL: Config.Redacted("ACCESS_EMAIL"),
        ACCESS_AUD: access.aud,
        ACCESS_TEAM_DOMAIN: Config.String("ACCESS_TEAM_DOMAIN"),
      },
      assets: { runWorkerFirst: true },
      access,
      dev: { access: { identity: { email: accessEmail } } },
    });
    return { botUrl: bot.url.as<string>(), appUrl: app.url.as<string>() };
  }),
);
