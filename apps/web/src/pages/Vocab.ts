import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Api, GetVocab } from "../api.ts";

export const VocabMessage = UiSchema.TaggedEnum({
  SelectedState: { state: Schema.String },
  UpdatedSearch: { q: Schema.String },
});

const STATES = ["", "new", "shaky", "solid"] as const;

const due = (at: number | null) => {
  if (at === null) return "";
  const days = Math.round((at - Date.now()) / 86_400_000);
  return days <= 0 ? "due" : `in ${days}d`;
};

export const VocabPageNoDeps = Html.component({
  name: "VocabPage",
  model: Schema.Struct({ state: Schema.String, q: Schema.String }),
  message: VocabMessage,
  queries: { words: { query: GetVocab, args: () => ({}) } },
}).make({
  init: () => ({ state: "", q: "" }),
  update: ($, message) =>
    VocabMessage.match(message, {
      SelectedState: ({ state }) => $.evolve({ state }),
      UpdatedSearch: ({ q }) => $.evolve({ q }),
    }),
  head: () => [Head.title("Vocab")],
  view: (h, model) =>
    AsyncResult.match(h.queries.words, {
      onInitial: () => h.p("Loading…"),
      onFailure: () => h.p.attr("role", "alert").children("Couldn't load the vocabulary."),
      onSuccess: ({ value }) => {
        const q = model.q.trim().toLowerCase();
        const shown = value
          .filter((w) => model.state === "" || w.state === model.state)
          .filter((w) => q === "" || w.hr.toLowerCase().includes(q) || w.en.toLowerCase().includes(q));
        const count = (state: string) => value.filter((w) => state === "" || w.state === state).length;
        return h.section(
          h.h1("Vocab"),
          h.div.class("chips").children(
            STATES.map((s) =>
              h.button
                .key(s || "all")
                .class("chip", s && `state-${s}`, model.state === s && "active")
                .on("click", VocabMessage.SelectedState({ state: s }))
                .children(`${s || "all"} · ${count(s)}`),
            ),
            h.input
              .attrs({ type: "search", placeholder: "Search", "aria-label": "Search words" })
              .value(model.q)
              .on("input", ({ value }) => VocabMessage.UpdatedSearch({ q: value })),
          ),
          h.table.class("vocab").children(
            h.thead(h.tr(h.th("Croatian"), h.th("English"), h.th("State"), h.th("Used"), h.th("Review"))),
            h.tbody(
              shown.map((w) =>
                h.tr.key(String(w.id)).children(
                  h.td.class("hr").children(w.hr),
                  h.td(w.en, w.note ? h.div.class("note").children(w.note) : null),
                  h.td(h.span.class("tag", `state-${w.state}`).children(w.state)),
                  h.td(w.misusedCount > 0 ? `${w.usedCount} (✗${w.misusedCount})` : String(w.usedCount)),
                  h.td.class("muted").children(due(w.dueAt)),
                ),
              ),
            ),
          ),
        );
      },
    }),
});

export const VocabPage = VocabPageNoDeps.pipe(Component.provide(GetVocab.layer.pipe(Layer.provide(Api.layerHttp))));
