/**
 * Hand the ChatGPT tokens from `.secrets/chatgpt.json` to the Durable Object.
 *
 *   bun scripts/push-tokens.ts <bot-url>               # production: the DO takes over refreshing
 *   bun scripts/push-tokens.ts <bot-url> --no-refresh  # local dev: access token only
 *
 * After a normal push the DO is the only refresher (refresh tokens rotate),
 * so the local file is renamed to `chatgpt.pushed.json` and no longer used.
 * `--no-refresh` sends a dummy refresh token, so a local DO can use the access
 * token for up to an hour without rotating the real refresh token.
 * Needs ADMIN_TOKEN in the environment (bun loads `.env`).
 */
import { BunServices } from "@effect/platform-bun";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { CREDENTIALS_FILE, localAccessToken, readCredentials, SECRETS_DIR } from "./credentials.ts";
import { FetchHttpClient } from "effect/http";

const [url, flag] = process.argv.slice(2);
if (!url) {
  console.error("usage: bun scripts/push-tokens.ts <bot-url> [--no-refresh]");
  process.exit(1);
}
const adminToken = process.env.ADMIN_TOKEN;
if (!adminToken) {
  console.error("ADMIN_TOKEN is not set (.env)");
  process.exit(1);
}
const noRefresh = flag === "--no-refresh";

const program = Effect.gen(function* () {
  if (noRefresh) yield* localAccessToken.pipe(Effect.provide(FetchHttpClient.layer));
  const credentials = yield* readCredentials;
  const body = noRefresh ? { ...credentials, refreshToken: "local-dev-no-refresh" } : credentials;
  const response = yield* Effect.promise(() =>
    fetch(`${url.replace(/\/$/, "")}/admin/credentials`, {
      method: "POST",
      headers: { authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  const result = yield* Effect.promise(() => response.text());
  console.log(response.status, result);
  if (!response.ok || !result.includes('"ok":true')) return yield* Effect.die(new Error("push failed"));
  if (!noRefresh) {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.rename(CREDENTIALS_FILE, `${SECRETS_DIR}/chatgpt.pushed.json`);
    console.log("The DO now owns the tokens; local copy renamed to chatgpt.pushed.json.");
  }
  const minutes = Math.round((credentials.expiresAt - Date.now()) / 60000);
  console.log(`access token valid for ${minutes} more minutes`);
});

program.pipe(Effect.provide(BunServices.layer), Effect.runPromise);
