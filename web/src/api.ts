/** The web app's data: Schemas for the `/api` JSON, one service, and the queries. */
import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { Query } from "effect/ui";

const State = Schema.Literals(["new", "shaky", "solid"]);

export const Pattern = Schema.Struct({
  category: Schema.String,
  state: State,
  mistakes: Schema.Number,
  exercises_right: Schema.Number,
  exercises_wrong: Schema.Number,
});

export const Mistake = Schema.Struct({
  id: Schema.Number,
  original: Schema.String,
  correction: Schema.String,
  category: Schema.String,
  explanation: Schema.String,
  sentence: Schema.String,
  corrected_sentence: Schema.String,
  created_at: Schema.Number,
});
export type Mistake = typeof Mistake.Type;

export const Mistakes = Schema.Struct({ patterns: Schema.Array(Pattern), mistakes: Schema.Array(Mistake) });

export const LessonSummary = Schema.Struct({
  id: Schema.String,
  week: Schema.String,
  category: Schema.String,
  title: Schema.String,
  score: Schema.NullOr(Schema.Number),
  submittedAt: Schema.NullOr(Schema.Number),
});

export const Exercise = Schema.Struct({ kind: Schema.String, prompt: Schema.String, answer: Schema.String });
export const Grade = Schema.Struct({ correct: Schema.Boolean, feedback: Schema.String });

export const Lesson = Schema.Struct({
  id: Schema.String,
  week: Schema.String,
  category: Schema.String,
  title: Schema.String,
  explanation: Schema.String,
  sentences: Schema.Array(Schema.Struct({ original: Schema.String, corrected: Schema.String })),
  exercises: Schema.Array(Exercise),
  answers: Schema.NullOr(Schema.Array(Schema.String)),
  grades: Schema.NullOr(Schema.Array(Grade)),
  score: Schema.NullOr(Schema.Number),
  submittedAt: Schema.NullOr(Schema.Number),
});
export type Lesson = typeof Lesson.Type;

export const Word = Schema.Struct({
  id: Schema.Number,
  hr: Schema.String,
  en: Schema.String,
  topic: Schema.NullOr(Schema.String),
  source: Schema.String,
  state: State,
  dueAt: Schema.NullOr(Schema.Number),
  usedCount: Schema.Number,
  misusedCount: Schema.Number,
});
export type Word = typeof Word.Type;

export class ApiError extends Schema.TaggedError<ApiError>()("ApiError", { reason: Schema.String }) {}

export const LessonsTag = Query.Tag("lessons");

export class Api extends Context.Service<
  Api,
  {
    readonly mistakes: Effect.Effect<typeof Mistakes.Type, ApiError>;
    readonly lessons: Effect.Effect<ReadonlyArray<typeof LessonSummary.Type>, ApiError>;
    lesson(id: string): Effect.Effect<Lesson, ApiError>;
    submit(id: string, answers: ReadonlyArray<string>): Effect.Effect<Lesson, ApiError>;
    readonly vocab: Effect.Effect<ReadonlyArray<Word>, ApiError>;
  }
>()("razgovor/Api") {
  static readonly layerHttp = Layer.effect(
    Api,
    Effect.gen(function* () {
      const client = (yield* HttpClient.HttpClient).pipe(
        HttpClient.mapRequestInput(HttpClientRequest.prependUrl("/api")),
      );
      const get = <A, I>(path: string, schema: Schema.Codec<A, I>) =>
        client.get(path).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
          Effect.mapError((error) => new ApiError({ reason: error.message })),
        );
      const path = (id: string) => `/lessons/${encodeURIComponent(id)}`;
      return Api.of({
        mistakes: get("/mistakes", Mistakes),
        lessons: get("/lessons", Schema.Array(LessonSummary)),
        lesson: (id) => get(path(id), Lesson),
        submit: (id, answers) =>
          Effect.gen(function* () {
            const response = yield* client.execute(
              HttpClientRequest.post(`${path(id)}/submit`).pipe(HttpClientRequest.bodyJsonUnsafe({ answers })),
            );
            if (response.status !== 200) {
              const body = (yield* response.json.pipe(Effect.orElseSucceed(() => ({})))) as { error?: string };
              return yield* new ApiError({ reason: body.error ?? `HTTP ${response.status}` });
            }
            const { lesson } = yield* HttpClientResponse.schemaBodyJson(Schema.Struct({ lesson: Lesson }))(response);
            return lesson;
          }).pipe(
            Effect.catchTags({
              HttpClientError: (error) => Effect.fail(new ApiError({ reason: error.message })),
              SchemaError: (error) => Effect.fail(new ApiError({ reason: error.message })),
            }),
          ),
        vocab: get("/vocab", Schema.Array(Word)),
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
  success: Schema.Array(Word),
  error: ApiError,
  staleTime: "1 minute",
}) {
  static readonly layer = this.toLayer(Effect.map(Api, (api: Api["Service"]) => () => api.vocab));
}
