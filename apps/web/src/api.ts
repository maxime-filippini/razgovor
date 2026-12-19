/** The web app's data: one service over the typed `RazgovorApi` client, and the queries. */
import {
  Aside,
  Lesson,
  LessonSummary,
  Mistakes,
  RazgovorApi,
  VocabWord,
  type Lesson as LessonType,
} from "@razgovor/api/Api";
import { Context, Effect, Layer, Schema } from "effect";
import * as HttpApiClient from "effect/http-api/HttpApiClient";
import { Query } from "effect/ui";

export { Lesson, type Mistake } from "@razgovor/api/Api";

export class ApiError extends Schema.TaggedError<ApiError>()("ApiError", { reason: Schema.String }) {}

export const LessonsTag = Query.Tag("lessons");

/** What the user sees when a call fails. */
const reason = (error: unknown): string => {
  if (typeof error === "object" && error !== null && "_tag" in error) {
    if (error._tag === "LessonNotFound") return "Lesson not found.";
    if (error._tag === "ModelUnavailable" && "message" in error) return String(error.message);
  }
  return error instanceof Error ? error.message : String(error);
};

export class Api extends Context.Service<
  Api,
  {
    readonly mistakes: Effect.Effect<Mistakes, ApiError>;
    readonly lessons: Effect.Effect<ReadonlyArray<LessonSummary>, ApiError>;
    lesson(id: string): Effect.Effect<LessonType, ApiError>;
    submit(id: string, answers: ReadonlyArray<string>): Effect.Effect<LessonType, ApiError>;
    readonly vocab: Effect.Effect<ReadonlyArray<VocabWord>, ApiError>;
    readonly asides: Effect.Effect<ReadonlyArray<Aside>, ApiError>;
  }
>()("razgovor/Api") {
  static readonly layerHttp = Layer.effect(
    Api,
    Effect.gen(function* () {
      const { data } = yield* HttpApiClient.make(RazgovorApi);
      const call = <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(Effect.mapError((error) => new ApiError({ reason: reason(error) })));
      return Api.of({
        mistakes: call(data.mistakes()),
        lessons: call(data.lessons()),
        lesson: (id) => call(data.lesson({ params: { id } })),
        submit: (id, answers) => call(data.submitLesson({ params: { id }, payload: { answers } })),
        vocab: call(data.vocab()),
        asides: call(data.asides()),
      });
    }),
  );
}

export class GetMistakes extends Query.Service<GetMistakes>()("razgovor/GetMistakes", {
  success: Mistakes,
  error: ApiError,
  staleTime: "1 minute",
}) {
  static readonly layer = this.toLayer(Effect.map(Api, (api: Api["Service"]) => () => api.mistakes));
}

export class ListLessons extends Query.Service<ListLessons>()("razgovor/ListLessons", {
  success: Schema.Array(LessonSummary),
  error: ApiError,
  staleTime: "1 minute",
  tags: [LessonsTag],
}) {
  static readonly layer = this.toLayer(Effect.map(Api, (api: Api["Service"]) => () => api.lessons));
}

export class GetLesson extends Query.Service<GetLesson>()("razgovor/GetLesson", {
  args: { id: Schema.String },
  success: Lesson,
  error: ApiError,
  staleTime: "1 minute",
  tags: [LessonsTag],
}) {
  static readonly layer = this.toLayer(Effect.map(Api, (api: Api["Service"]) => ({ id }) => api.lesson(id)));
}

export class GetVocab extends Query.Service<GetVocab>()("razgovor/GetVocab", {
  success: Schema.Array(VocabWord),
  error: ApiError,
  staleTime: "1 minute",
}) {
  static readonly layer = this.toLayer(Effect.map(Api, (api: Api["Service"]) => () => api.vocab));
}

export class ListAsides extends Query.Service<ListAsides>()("razgovor/ListAsides", {
  success: Schema.Array(Aside),
  error: ApiError,
  staleTime: "1 minute",
}) {
  static readonly layer = this.toLayer(Effect.map(Api, (api: Api["Service"]) => () => api.asides));
}
