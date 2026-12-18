/**
 * Sign in with ChatGPT, locally, once.
 *
 *   bun scripts/login.ts start            # prints a URL to open in your browser
 *   bun scripts/login.ts finish '<url>'   # paste the URL the browser ended on
 *
 * After you approve, the browser is sent to http://127.0.0.1:1455/auth/callback?...
 * Nothing listens there when this runs on a remote host, so the page fails to
 * load: copy the full URL from the address bar and pass it to `finish`.
 *
 * Writes `.secrets/chatgpt.json` (mode 600). Then hand it to the deployed bot
 * with `bun scripts/push-tokens.ts`; from then on the Durable Object is the
 * only refresher, so do not keep using this copy.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { authorizeUrl, codeChallenge, exchangeCode, PLAN_SCOPE, randomValue } from "../src/chatgpt/oauth.ts";
import { CREDENTIALS_FILE, HOST_FILE, PENDING_FILE, readJson, writeJson } from "./credentials.ts";

const REDIRECT_URI = "http://127.0.0.1:1455/auth/callback";

const Pending = Schema.Struct({
  state: Schema.String,
  nonce: Schema.String,
  verifier: Schema.String,
  clientId: Schema.optional(Schema.String),
});

const hostId = Effect.gen(function* () {
  const existing = (yield* readJson(HOST_FILE)) as { hostId?: string } | undefined;
  if (existing?.hostId) return existing.hostId;
  const id = `urn:uuid:${crypto.randomUUID()}`;
  yield* writeJson(HOST_FILE, { hostId: id });
  return id;
});

const savedClientId = readJson(CREDENTIALS_FILE).pipe(
  Effect.map((json) => (json as { clientId?: string } | undefined)?.clientId),
);

const start = Effect.gen(function* () {
  const pending = { state: randomValue(), nonce: randomValue(), verifier: randomValue(), clientId: yield* savedClientId };
  yield* writeJson(PENDING_FILE, pending);
  const url = authorizeUrl({
    clientId: pending.clientId,
    redirectUri: REDIRECT_URI,
    state: pending.state,
    nonce: pending.nonce,
    challenge: yield* codeChallenge(pending.verifier),
    hostId: yield* hostId,
    appName: "Razgovor",
  });
  console.log("Open this URL in your browser and approve:\n");
  console.log(url);
  console.log("\nThen run: bun scripts/login.ts finish '<the URL your browser ended on>'");
});

const finish = (callbackUrl: string) =>
  Effect.gen(function* () {
    const pending = yield* Schema.decodeUnknownEffect(Pending)(yield* readJson(PENDING_FILE));
    const url = new URL(callbackUrl);
    if (url.searchParams.get("state") !== pending.state) {
      return yield* Effect.die(new Error("State mismatch: use the URL from the latest `start`."));
    }
    const error = url.searchParams.get("error");
    if (error) return yield* Effect.die(new Error(`Sign-in failed: ${error}`));
    const code = url.searchParams.get("code");
    const clientId = url.searchParams.get("client_id") ?? pending.clientId;
    if (!code || !clientId || clientId === "dynamic_agent_client") {
      return yield* Effect.die(new Error("Callback URL has no code or issued client_id."));
    }
    const { credentials, email } = yield* exchangeCode({
      clientId,
      code,
      verifier: pending.verifier,
      redirectUri: REDIRECT_URI,
      nonce: pending.nonce,
    });
    yield* writeJson(CREDENTIALS_FILE, credentials);
    console.log(`Signed in${email ? ` as ${email}` : ""}. Saved ${CREDENTIALS_FILE}.`);
    console.log(`Scopes: ${credentials.scopes.join(" ")}`);
    if (!credentials.scopes.includes(PLAN_SCOPE)) {
      console.log(`WARNING: ${PLAN_SCOPE} was not granted, so plan usage will not work.`);
    }
  });

const [command, arg] = process.argv.slice(2);
const program =
  command === "start"
    ? start
    : command === "finish" && arg
      ? finish(arg)
      : Effect.die(new Error("Usage: bun scripts/login.ts start | finish '<url>'"));

program.pipe(Effect.provide(Layer.mergeAll(BunServices.layer, FetchHttpClient.layer)), BunRuntime.runMain);
