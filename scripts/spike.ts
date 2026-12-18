/**
 * Spike: prove a ChatGPT-plan token works through `effect/ai` + `@effect/ai-openai`.
 *
 *   bun scripts/spike.ts [model]
 *
 * 1. Lists the models the plan offers (GET /v1/models).
 * 2. Streams one reply (LanguageModel.streamText) with a system prompt sent as `instructions`.
 * 3. Asks for structured output (LanguageModel.generateObject), served from a stream.
 *
 * Uses `.secrets/chatgpt.json` from scripts/login.ts. Refreshes it if expired.
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as LanguageModel from "effect/ai/LanguageModel";
import * as Prompt from "effect/ai/Prompt";
import { refresh, RESOURCE } from "../src/chatgpt/oauth.ts";
import * as PlanModel from "../src/chatgpt/PlanModel.ts";
import { CREDENTIALS_FILE, readCredentials, writeJson } from "./credentials.ts";

const token = Effect.gen(function* () {
  let credentials = yield* readCredentials;
  if (credentials.expiresAt - Date.now() < 60_000) {
    console.log("Access token expired; refreshing (the refresh token rotates).");
    credentials = yield* refresh(credentials);
    yield* writeJson(CREDENTIALS_FILE, credentials);
  }
  return credentials.accessToken;
});

const listModels = (accessToken: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.get(`${RESOURCE}/models`).pipe(
        HttpClientRequest.bearerToken(accessToken),
        HttpClientRequest.acceptJson,
      ),
    );
    const body = (yield* response.json) as { models?: Array<{ slug: string; display_name: string; visibility: string }> };
    console.log(`GET /models -> ${response.status}`);
    const listed = (body.models ?? []).filter((m) => m.visibility === "list");
    for (const m of listed) console.log(`  ${m.slug}  (${m.display_name})`);
    if (!body.models) console.log(JSON.stringify(body).slice(0, 500));
    return listed.map((m) => m.slug);
  });

const Reply = Schema.Struct({
  reply: Schema.String,
  mistakes: Schema.Array(Schema.Struct({ original: Schema.String, correction: Schema.String })),
});

const program = Effect.gen(function* () {
  const accessToken = yield* token;
  const models = yield* listModels(accessToken);
  const model = process.argv[2] ?? models[0] ?? PlanModel.DEFAULT_MODEL;
  console.log(`\nUsing model ${model}\n`);

  const run = <A, E>(effect: Effect.Effect<A, E, LanguageModel.LanguageModel>) =>
    effect.pipe(
      Effect.provide(PlanModel.layer(model)),
      Effect.provideService(PlanModel.AccessToken, { get: Effect.succeed(accessToken) }),
    );

  console.log("--- streamText");
  const started = Date.now();
  let deltas = 0;
  yield* LanguageModel.streamText({
    prompt: Prompt.make([
      { role: "system", content: "Ti si Ana, prijateljica iz Zagreba. Odgovaraj kratko, samo na hrvatskom." },
      { role: "user", content: "Bok! Jučer sam bio u hardware store. Kako si?" },
    ]),
  }).pipe(
    Stream.runForEach((part) =>
      Effect.sync(() => {
        if (part.type === "text-delta") {
          deltas++;
          process.stdout.write(part.delta);
        } else if (part.type === "finish") {
          console.log(`\n[finish: ${part.reason}, ${deltas} deltas, ${Date.now() - started} ms]`);
        }
      }),
    ),
    run,
  );

  console.log("\n--- generateObject");
  const object = yield* LanguageModel.generateObject({
    objectName: "reply",
    schema: Reply,
    prompt: Prompt.make([
      { role: "system", content: "Reply in Croatian and list the learner's mistakes." },
      { role: "user", content: "Ja ima dva brata i jedna sestra." },
    ]),
  }).pipe(run);
  console.log(JSON.stringify(object.value, null, 2));
}).pipe(
  Effect.tapError((error) =>
    Effect.sync(() => {
      const e = error as { _tag?: string; reason?: { _tag?: string }; message?: string };
      console.error(`\nFAILED: ${e._tag}/${e.reason?._tag}: ${e.message}`);
      if (e._tag === "AiError") console.error(`classified as: ${PlanModel.classify(error as never)}`);
    }),
  ),
);

program.pipe(Effect.provide(Layer.mergeAll(BunServices.layer, FetchHttpClient.layer)), BunRuntime.runMain);
