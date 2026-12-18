import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Api, GetMistakes, type Mistake } from "../api.ts";

export const MistakesMessage = UiSchema.TaggedEnum({ SelectedCategory: { category: Schema.String } });

const day = (at: number) => new Date(at).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

export const MistakesPageNoDeps = Html.component({
  name: "MistakesPage",
  model: Schema.Struct({ category: Schema.String }),
  message: MistakesMessage,
  queries: { data: { query: GetMistakes, args: () => ({}) } },
}).make({
  init: () => ({ category: "" }),
  update: ($, message) => MistakesMessage.match(message, { SelectedCategory: ({ category }) => ({ category }) }),
  head: () => [Head.title("Mistakes")],
  view: (h, model) =>
    AsyncResult.match(h.queries.data, {
      onInitial: () => h.p("Loading…"),
      onFailure: () => h.p.attr("role", "alert").children("Couldn't load the mistakes."),
      onSuccess: ({ value }) => {
        const shown = value.mistakes.filter((m) => model.category === "" || m.category === model.category);
        const byDay = new Map<string, Array<Mistake>>();
        for (const m of shown) byDay.set(day(m.created_at), [...(byDay.get(day(m.created_at)) ?? []), m]);
        return h.section(
          h.h1("Mistakes"),
          value.patterns.length === 0
            ? h.p.class("muted").children("No mistakes yet. Go chat with Petra!")
            : h.div.class("chips").children(
                h.button
                  .class("chip", model.category === "" && "active")
                  .on("click", MistakesMessage.SelectedCategory({ category: "" }))
                  .children("All"),
                value.patterns.map((p) =>
                  h.button
                    .key(p.category)
                    .class("chip", `state-${p.state}`, model.category === p.category && "active")
                    .on("click", MistakesMessage.SelectedCategory({ category: p.category }))
                    .children(`${p.category.replace("_", " ")} · ${p.mistakes}`),
                ),
              ),
          [...byDay.entries()].map(([d, ms]) =>
            h.div.key(d).children(
              h.h2.class("day").children(d),
              h.ul.class("mistakes").children(
                ms.map((m) =>
                  h.li.key(String(m.id)).children(
                    h.p.class("pair").children(h.s(m.original), " → ", h.strong(m.correction), h.span.class("tag").children(m.category.replace("_", " "))),
                    h.p.class("sentence").children(m.corrected_sentence),
                    h.p.class("muted").children(m.explanation),
                  ),
                ),
              ),
            ),
          ),
        );
      },
    }),
});

export const MistakesPage = MistakesPageNoDeps.pipe(Component.provide(GetMistakes.layer.pipe(Layer.provide(Api.layerHttp))));
