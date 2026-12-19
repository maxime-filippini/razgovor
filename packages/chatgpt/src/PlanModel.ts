/**
 * The one `LanguageModel` layer: OpenAI Responses API paid by the ChatGPT plan
 * ("Sign in with ChatGPT" token sharing).
 *
 * It wraps `@effect/ai-openai`'s client so that every request respects the
 * preview limits (https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations):
 *
 * - `store: false` and `stream: true` always. Non-streamed calls
 *   (`generateText`, `generateObject`) are served from a stream.
 * - no `temperature`, `max_output_tokens`, `previous_response_id`, ...
 * - no `system` role: leading system/developer messages become `instructions`.
 * - stream failures (`response.failed`, `error` events) fail the effect
 *   instead of turning into error parts, so callers can stay quiet.
 *
 * The access token comes from the `AccessToken` service, read on each request.
 * Swapping to an API key or a home VM later replaces only this file.
 */
import { OpenAiClient, OpenAiLanguageModel } from "@effect/ai-openai";
import type * as OpenAiSchema from "@effect/ai-openai/OpenAiSchema";
import * as AiError from "effect/ai/AiError";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { RESOURCE } from "./oauth.ts";

/** Supplies a valid (refreshed if needed) access token. */
export class AccessToken extends Context.Service<
  AccessToken,
  { readonly get: Effect.Effect<string, AiError.AiError> }
>()("razgovor/AccessToken") {}

/**
 * The default model, for the tools and as the layer's base. The bot picks a
 * model and effort per job (apps/bot/src/models.ts). Check `/v1/models`
 * (tools/spike.ts) when it changes.
 */
export const DEFAULT_MODEL = "gpt-6.2-sol";

/** `reasoning.effort` values the Responses API takes. Sol rejects "none". */
export type Effort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelChoice {
  readonly model: string;
  readonly effort: Effort;
}

/**
 * Run a `LanguageModel` call on a given model and effort. Always set the
 * effort explicitly: the defaults differ by model.
 */
export const using = (choice: ModelChoice) =>
  OpenAiLanguageModel.withConfigOverride({ model: choice.model, reasoning: { effort: choice.effort } });

const FORBIDDEN_FIELDS = [
  "background",
  "conversation",
  "max_output_tokens",
  "max_tool_calls",
  "metadata",
  "moderation",
  "prompt",
  "prompt_cache_retention",
  "safety_identifier",
  "temperature",
  "top_logprobs",
  "top_p",
  "truncation",
  "user",
  "previous_response_id",
] as const;

type CreateResponse = typeof OpenAiSchema.CreateResponse.Encoded;
type StreamEvent = typeof OpenAiSchema.ResponseStreamEvent.Type;
type ResponseBody = typeof OpenAiSchema.Response.Type;
/** Stream events include an open-ended fallback member, which defeats narrowing on `type`. */
type Loose = {
  readonly type: string;
  readonly response?: { readonly error?: { code?: string | null; message?: string } | null };
  readonly error?: { code?: string | null; message?: string };
  readonly code?: string | null;
  readonly message?: string;
  readonly output_index?: number;
  readonly item?: unknown;
};

const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === "object" && "text" in part ? String(part.text) : ""))
      .join("");
  }
  return "";
};

/** Apply the preview constraints to a request body. Exported for tests. */
export const constrain = (payload: CreateResponse): CreateResponse => {
  const body: Record<string, unknown> = { ...payload };
  for (const field of FORBIDDEN_FIELDS) delete body[field];
  const input = Array.isArray(payload.input) ? [...payload.input] : payload.input;
  const instructions: Array<string> = payload.instructions ? [payload.instructions] : [];
  if (Array.isArray(input)) {
    while (input.length > 0) {
      const first = input[0] as { role?: string; content?: unknown };
      if (first.role !== "system" && first.role !== "developer") break;
      instructions.push(textOf(first.content));
      input.shift();
    }
  }
  body.input = input;
  if (instructions.length > 0) body.instructions = instructions.join("\n\n");
  body.store = false;
  return body as CreateResponse;
};

const fail = (method: string, reason: AiError.AiErrorReason) =>
  new AiError.AiError({ module: "PlanModel", method, reason });

/** Turn an error carried inside the stream into an `AiError`. */
const streamError = (
  method: string,
  error: { readonly code?: string | null; readonly message?: string } | null | undefined,
): AiError.AiError => {
  const code = error?.code ?? undefined;
  const description = `${code ?? "error"}: ${error?.message ?? "stream failed"}`;
  const metadata = { openai: { errorCode: code ?? null } } as never;
  if (code === "subscription_sharing_usage_limit_exceeded" || code === "rate_limit_exceeded") {
    return fail(method, new AiError.RateLimitError({ metadata }));
  }
  if (code?.startsWith("subscription_sharing_invalid_user") || code === "invalid_api_key") {
    return fail(method, new AiError.AuthenticationError({ kind: "InvalidKey", description, metadata }));
  }
  if (code === "subscription_sharing_user_not_eligible" || code?.startsWith("chatpass_v2")) {
    return fail(method, new AiError.AuthenticationError({ kind: "InsufficientPermissions", description, metadata }));
  }
  if (code?.endsWith("_unavailable") || code === "server_error") {
    return fail(method, new AiError.InternalProviderError({ description, metadata }));
  }
  return fail(method, new AiError.InvalidRequestError({ description, metadata }));
};

/** The `OpenAiClient` backed by plan tokens. */
export const PlanClientLayer = Layer.effect(
  OpenAiClient.OpenAiClient,
  Effect.gen(function* () {
    const token = yield* AccessToken;
    const http = yield* HttpClient.HttpClient;

    // `OpenAiClient.make` is cheap: build one per token.
    let cached: { token: string; client: OpenAiClient.Service } | undefined;
    const clientFor = Effect.fnUntraced(function* () {
      const value = yield* token.get;
      if (cached?.token !== value) {
        const client = yield* OpenAiClient.make({
          apiKey: Redacted.make(value),
          apiUrl: RESOURCE,
          transformClient: HttpClient.mapRequest(HttpClientRequest.setHeader("accept", "text/event-stream")),
        }).pipe(Effect.provideService(HttpClient.HttpClient, http));
        cached = { token: value, client };
      }
      return cached.client;
    });

    const createResponseStream: OpenAiClient.Service["createResponseStream"] = (payload) =>
      Effect.gen(function* () {
        const client = yield* clientFor();
        const [response, stream] = yield* client.createResponseStream(constrain(payload));
        const checked = stream.pipe(
          Stream.mapEffect((event: StreamEvent) => {
            const e = event as Loose;
            if (e.type === "response.failed") return Effect.fail(streamError("streamText", e.response?.error));
            if (e.type === "error") return Effect.fail(streamError("streamText", e.error ?? e));
            return Effect.succeed(event);
          }),
        );
        return [response, checked] as const;
      });

    const createResponse: OpenAiClient.Service["createResponse"] = (payload) =>
      Effect.gen(function* () {
        const [response, stream] = yield* createResponseStream(payload);
        const items: Array<ResponseBody["output"][number]> = [];
        let final: ResponseBody | undefined;
        yield* Stream.runForEach(stream, (event) =>
          Effect.sync(() => {
            const e = event as Loose;
            if (e.type === "response.output_item.done") items[e.output_index as number] = e.item as never;
            else if (e.type === "response.completed" || e.type === "response.incomplete") final = e.response as never;
          }),
        );
        if (!final) {
          return yield* fail(
            "generateText",
            new AiError.InvalidResponseError({ description: "stream ended before response.completed" } as never),
          );
        }
        const output = final.output.length > 0 ? final.output : items.filter((item) => item !== undefined);
        return [{ ...final, output }, response] as const;
      });

    const unsupported = (method: string) => () =>
      Effect.fail(fail(method, new AiError.InvalidRequestError({ description: "not available on the ChatGPT plan" })));

    return OpenAiClient.OpenAiClient.of({
      client: http,
      createResponse,
      createResponseStream,
      createEmbedding: unsupported("createEmbedding"),
      createDecisions: unsupported("createDecisions"),
      createTranscription: unsupported("createTranscription"),
    });
  }),
);

/** `LanguageModel` on the ChatGPT plan. Needs `AccessToken` and an `HttpClient`. */
export const layer = (model: string = DEFAULT_MODEL) =>
  OpenAiLanguageModel.layer({ model, config: { store: false } }).pipe(Layer.provide(PlanClientLayer));

/** How the bot should react to a model failure. */
export type Unavailability = "usage_limit" | "auth" | "transient" | "bad_request";

export const classify = (error: AiError.AiError): Unavailability => {
  switch (error.reason._tag) {
    case "RateLimitError":
    case "QuotaExhaustedError":
      return "usage_limit";
    case "AuthenticationError":
      return "auth";
    case "NetworkError":
    case "InternalProviderError":
      return "transient";
    default:
      return "bad_request";
  }
};
