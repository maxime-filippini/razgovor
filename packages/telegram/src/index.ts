/** A tiny Telegram Bot API client and the update shapes the bot reads. */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const Chat = Schema.Struct({ id: Schema.Number });

export const Message = Schema.Struct({
  message_id: Schema.Number,
  date: Schema.Number,
  chat: Chat,
  text: Schema.optional(Schema.String),
  reply_to_message: Schema.optional(Schema.Struct({ message_id: Schema.Number, text: Schema.optional(Schema.String) })),
});
export type Message = typeof Message.Type;

export const CallbackQuery = Schema.Struct({
  id: Schema.String,
  data: Schema.optional(Schema.String),
  message: Schema.optional(Message),
});
export type CallbackQuery = typeof CallbackQuery.Type;

export const Update = Schema.Struct({
  update_id: Schema.Number,
  message: Schema.optional(Message),
  callback_query: Schema.optional(CallbackQuery),
});
export type Update = typeof Update.Type;

export class TelegramError extends Schema.TaggedError<TelegramError>()("TelegramError", {
  method: Schema.String,
  description: Schema.String,
}) {}

export interface InlineButton {
  readonly text: string;
  readonly callback_data: string;
}

export interface SendOptions {
  readonly buttons?: ReadonlyArray<ReadonlyArray<InlineButton>>;
  readonly replyTo?: number;
}

export class Telegram extends Context.Service<
  Telegram,
  {
    readonly call: <A = unknown>(method: string, body: Record<string, unknown>) => Effect.Effect<A, TelegramError>;
    /** Send to my chat. Returns the Telegram message_id. */
    readonly send: (text: string, options?: SendOptions) => Effect.Effect<number, TelegramError>;
    readonly typing: Effect.Effect<void>;
    readonly answerCallback: (id: string, text?: string) => Effect.Effect<void>;
    readonly chatId: number;
  }
>()("razgovor/Telegram") {}

export const layer = (options: {
  readonly token: Redacted.Redacted<string>;
  readonly chatId: number;
  /** Bot API base URL; a local fake in dev tests. */
  readonly apiUrl?: string;
}) =>
  Layer.effect(
    Telegram,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const token = Redacted.value(options.token);
      const base = options.apiUrl ?? "https://api.telegram.org";
      // Request errors print the URL, which carries the bot token.
      const scrub = (text: string) => (token ? text.replaceAll(token, "<token>") : text);
      const call = <A = unknown>(method: string, body: Record<string, unknown>) =>
        http
          .execute(
            HttpClientRequest.post(`${base}/bot${token}/${method}`).pipe(
              HttpClientRequest.bodyJsonUnsafe(body),
            ),
          )
          .pipe(
            Effect.flatMap((response) => response.json),
            Effect.mapError((error) => new TelegramError({ method, description: scrub(String(error)) })),
            Effect.flatMap((json) => {
              const body = json as { ok: boolean; result?: A; description?: string };
              return body.ok
                ? Effect.succeed(body.result as A)
                : Effect.fail(new TelegramError({ method, description: body.description ?? "not ok" }));
            }),
          );

      const send = (text: string, opts?: SendOptions) =>
        call<{ message_id: number }>("sendMessage", {
          chat_id: options.chatId,
          text,
          ...(opts?.buttons ? { reply_markup: { inline_keyboard: opts.buttons } } : {}),
          ...(opts?.replyTo
            ? { reply_parameters: { message_id: opts.replyTo, allow_sending_without_reply: true } }
            : {}),
        }).pipe(Effect.map((result) => result.message_id));

      return Telegram.of({
        call,
        send,
        chatId: options.chatId,
        typing: call("sendChatAction", { chat_id: options.chatId, action: "typing" }).pipe(Effect.ignore),
        answerCallback: (id, text) =>
          call("answerCallbackQuery", { callback_query_id: id, ...(text ? { text } : {}) }).pipe(Effect.ignore),
      });
    }),
  );
