import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Api, GetLesson, Lesson, LessonsTag } from "../api.ts";
import { AppRoute } from "../routes.ts";

export const LessonMessage = UiSchema.TaggedEnum({
  UpdatedAnswer: { index: Schema.Number, value: Schema.String },
  SubmittedAnswers: {},
  SucceededSubmitLesson: { lesson: Lesson },
  FailedSubmitLesson: { reason: Schema.String },
});

export class SubmitLesson extends Command.Service<SubmitLesson>()("razgovor/SubmitLesson", {
  args: { id: Schema.String, answers: Schema.Array(Schema.String) },
  success: LessonMessage,
  invalidates: () => [LessonsTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* Api;
      return ({ id, answers }) =>
        api.submit(id, answers).pipe(
          Effect.match({
            onSuccess: (lesson) => LessonMessage.SucceededSubmitLesson({ lesson }),
            onFailure: (error) => LessonMessage.FailedSubmitLesson({ reason: error.reason }),
          }),
        );
    }),
  );
}

/** Paragraphs and **bold** from the lesson's Markdown; nothing else is needed. */
const paragraphs = (text: string) =>
  text.split(/\n{2,}/).map((para) =>
    para.split(/(\*\*[^*]+\*\*)/).map((part) =>
      part.startsWith("**") && part.endsWith("**") ? { bold: true, text: part.slice(2, -2) } : { bold: false, text: part },
    ),
  );

export const LessonPageNoDeps = Html.component({
  name: "LessonPage",
  props: Schema.Struct({ id: Schema.String }),
  model: Schema.Struct({ answers: Schema.Array(Schema.String), error: Schema.NullOr(Schema.String) }),
  message: LessonMessage,
  queries: { lesson: { query: GetLesson, args: ({ props }) => ({ id: props.id }) } },
}).make({
  init: () => ({ answers: [], error: null }),
  update: ($, message) =>
    LessonMessage.match(message, {
      UpdatedAnswer: ({ index, value }) =>
        $.evolve({
          answers: (answers) => {
            const next = [...answers];
            while (next.length <= index) next.push("");
            next[index] = value;
            return next;
          },
        }),
      SubmittedAnswers: () => {
        const lesson = $.queries.lesson;
        if (!AsyncResult.isSuccess(lesson)) return $.model;
        const answers = lesson.value.exercises.map((_, i) => $.model.answers[i] ?? "");
        return $.evolve({ error: null }).run(SubmitLesson.make({ id: $.props.id, answers }));
      },
      SucceededSubmitLesson: () => $.model,
      FailedSubmitLesson: ({ reason }) => $.evolve({ error: reason }),
    }),
  head: ({ queries }) => [Head.title(AsyncResult.isSuccess(queries.lesson) ? queries.lesson.value.title : "Lesson")],
  view: (h, model) =>
    AsyncResult.match(h.queries.lesson, {
      onInitial: () => h.p("Loading…"),
      onFailure: () => h.p.attr("role", "alert").children("Couldn't load this lesson."),
      onSuccess: ({ value: lesson }) =>
        h.article.class("lesson").children(
          h.p(h.a.attr("href", AppRoute.Lessons.href()).children("← Lessons")),
          h.h1(lesson.title),
          lesson.score !== null && h.p.class("score").children(`Score: ${Math.round(lesson.score * 100)}%`),
          h.div.class("explanation").children(
            paragraphs(lesson.explanation).map((parts, i) =>
              h.p.key(String(i)).children(parts.map((part) => (part.bold ? h.strong(part.text) : part.text))),
            ),
          ),
          lesson.sentences.length > 0 &&
            h.section(
              h.h2("Your sentences this week"),
              h.ul.class("sentences").children(
                lesson.sentences.map((s, i) => h.li.key(String(i)).children(h.s(s.original), h.br, h.strong(s.corrected))),
              ),
            ),
          h.section(
            h.h2("Exercises"),
            h.form.on("submit", LessonMessage.SubmittedAnswers()).children(
              h.ol.class("exercises").children(
                lesson.exercises.map((e, i) => {
                  const grade = lesson.grades?.[i];
                  return h.li.key(String(i)).children(
                    h.label(
                      h.span.class("kind").children(e.kind === "cloze" ? "Fill in" : "Translate"),
                      h.span.class("prompt").children(e.prompt),
                      lesson.submittedAt === null
                        ? h.input
                            .attrs({ type: "text", autocomplete: "off", autocapitalize: "off", spellcheck: "false" })
                            .value(model.answers[i] ?? "")
                            .on("input", ({ value }) => LessonMessage.UpdatedAnswer({ index: i, value }))
                        : h.span.class("answer", grade?.correct ? "right" : "wrong").children(lesson.answers?.[i] || "—"),
                    ),
                    grade &&
                      h.p.class("feedback").children(grade.correct ? "✅ " : "❌ ", grade.feedback, !grade.correct && e.answer ? ` (${e.answer})` : ""),
                  );
                }),
              ),
              lesson.submittedAt === null &&
                h.button.attr("type", "submit").disabled(h.isRunning(SubmitLesson)).children(h.isRunning(SubmitLesson) ? "Grading…" : "Submit"),
              model.error && h.p.attr("role", "alert").children(model.error),
            ),
          ),
        ),
    }),
});

export const LessonPage = LessonPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(GetLesson.layer, SubmitLesson.layer).pipe(Layer.provide(Api.layerHttp))),
);
