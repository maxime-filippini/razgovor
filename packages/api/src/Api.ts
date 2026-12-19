/**
 * The web app's API, defined once: the App Worker serves it (calling the Bot
 * Worker over a service binding) and the browser uses it as a typed client.
 * The data schemas are also the row shapes `@razgovor/db` decodes.
 */
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";
import * as Schema from "effect/Schema";

export const WordState = Schema.Literals(["new", "shaky", "solid"]);
export type WordState = typeof WordState.Type;

export const Pattern = Schema.Struct({
  category: Schema.String,
  state: WordState,
  mistakes: Schema.Number,
  exercisesRight: Schema.Number,
  exercisesWrong: Schema.Number,
});
export type Pattern = typeof Pattern.Type;

export const Mistake = Schema.Struct({
  id: Schema.Number,
  original: Schema.String,
  correction: Schema.String,
  category: Schema.String,
  explanation: Schema.String,
  sentence: Schema.String,
  correctedSentence: Schema.String,
  createdAt: Schema.Number,
});
export type Mistake = typeof Mistake.Type;

export const Mistakes = Schema.Struct({ patterns: Schema.Array(Pattern), mistakes: Schema.Array(Mistake) });
export type Mistakes = typeof Mistakes.Type;

export const Sentence = Schema.Struct({ original: Schema.String, corrected: Schema.String });
export const Exercise = Schema.Struct({ kind: Schema.String, prompt: Schema.String, answer: Schema.String });
export type Exercise = typeof Exercise.Type;
export const Grade = Schema.Struct({ correct: Schema.Boolean, feedback: Schema.String });
export type Grade = typeof Grade.Type;

export const LessonSummary = Schema.Struct({
  id: Schema.String,
  week: Schema.String,
  category: Schema.String,
  title: Schema.String,
  score: Schema.NullOr(Schema.Number),
  submittedAt: Schema.NullOr(Schema.Number),
});
export type LessonSummary = typeof LessonSummary.Type;

/** A lesson as the web app sees it: answers stay hidden until it is submitted. */
export const Lesson = Schema.Struct({
  ...LessonSummary.fields,
  explanation: Schema.String,
  sentences: Schema.Array(Sentence),
  exercises: Schema.Array(Exercise),
  answers: Schema.NullOr(Schema.Array(Schema.String)),
  grades: Schema.NullOr(Schema.Array(Grade)),
});
export type Lesson = typeof Lesson.Type;

export const VocabWord = Schema.Struct({
  id: Schema.Number,
  hr: Schema.String,
  en: Schema.String,
  topic: Schema.NullOr(Schema.String),
  source: Schema.String,
  /** Explanation for words saved with /save. */
  note: Schema.NullOr(Schema.String),
  kind: Schema.Literals(["word", "phrase"]),
  state: WordState,
  dueAt: Schema.NullOr(Schema.Number),
  usedCount: Schema.Number,
  misusedCount: Schema.Number,
});
export type VocabWord = typeof VocabWord.Type;

export const Aside = Schema.Struct({
  id: Schema.Number,
  question: Schema.String,
  answer: Schema.String,
  context: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
});
export type Aside = typeof Aside.Type;

export const Answers = Schema.Struct({ answers: Schema.Array(Schema.String.check(Schema.isMaxLength(500))) });

export class LessonNotFound extends Schema.TaggedError<LessonNotFound>()(
  "LessonNotFound",
  { id: Schema.String },
  { httpApiStatus: 404 },
) {}

export class ModelUnavailable extends Schema.TaggedError<ModelUnavailable>()(
  "ModelUnavailable",
  { message: Schema.String },
  { httpApiStatus: 503 },
) {}

const LessonId = Schema.Struct({ id: Schema.String });

export class DataGroup extends HttpApiGroup.make("data")
  .add(HttpApiEndpoint.get("mistakes", "/mistakes", { success: Mistakes }))
  .add(HttpApiEndpoint.get("lessons", "/lessons", { success: Schema.Array(LessonSummary) }))
  .add(HttpApiEndpoint.get("lesson", "/lessons/:id", { params: LessonId, success: Lesson, error: LessonNotFound }))
  .add(
    HttpApiEndpoint.post("submitLesson", "/lessons/:id/submit", {
      params: LessonId,
      payload: Answers,
      success: Lesson,
      error: [LessonNotFound, ModelUnavailable],
    }),
  )
  .add(HttpApiEndpoint.get("vocab", "/vocab", { success: Schema.Array(VocabWord) }))
  .add(HttpApiEndpoint.get("asides", "/asides", { success: Schema.Array(Aside) }))
  .prefix("/api") {}

export class RazgovorApi extends HttpApi.make("RazgovorApi").add(DataGroup) {}
