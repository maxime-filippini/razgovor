/**
 * Razgovor's infrastructure (Alchemy v2). Values come from `.env`
 * (see `.env.example`); nothing secret is committed.
 */
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Bot from "./src/Bot.ts";

export default Alchemy.Stack(
  "Razgovor",
  {
    providers: Cloudflare.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const bot = yield* Bot;
    return { botUrl: bot.url.as<string>() };
  }),
);
