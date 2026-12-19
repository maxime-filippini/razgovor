import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Api, ListLessons } from "../api.ts";
import { AppRoute } from "../routes.ts";

export const LessonsPageNoDeps = Html.component({
  name: "LessonsPage",
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({}),
  queries: { lessons: { query: ListLessons, args: () => ({}) } },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Lessons")],
  view: (h) =>
    AsyncResult.match(h.queries.lessons, {
      onInitial: () => h.p("Loading…"),
      onFailure: () => h.p.attr("role", "alert").children("Couldn't load the lessons."),
      onSuccess: ({ value }) =>
        h.section(
          h.h1("Lessons"),
          value.length === 0
            ? h.p.class("muted").children("No lessons yet. They are built every Friday evening from the week's mistakes.")
            : h.ul.class("lessons").children(
                value.map((l) =>
                  h.li.key(l.id).children(
                    h.a.attr("href", AppRoute.Lesson.href({ params: { id: l.id } })).children(l.title),
                    h.span.class("muted").children(` · week of ${l.week} · `),
                    l.score === null
                      ? h.span.class("tag").children("to do")
                      : h.span.class("tag", l.score >= 0.8 ? "state-solid" : "state-shaky").children(`${Math.round(l.score * 100)}%`),
                  ),
                ),
              ),
        ),
    }),
});

export const LessonsPage = LessonsPageNoDeps.pipe(Component.provide(ListLessons.layer.pipe(Layer.provide(Api.layerHttp))));
