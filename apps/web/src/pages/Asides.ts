import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Head, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Api, ListAsides } from "../api.ts";

const when = (at: number) =>
  new Date(at).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** Questions asked with /ask in Telegram, newest first. */
export const AsidesPageNoDeps = Html.component({
  name: "AsidesPage",
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({}),
  queries: { asides: { query: ListAsides, args: () => ({}) } },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  head: () => [Head.title("Asides")],
  view: (h) =>
    AsyncResult.match(h.queries.asides, {
      onInitial: () => h.p("Loading…"),
      onFailure: () => h.p.attr("role", "alert").children("Couldn't load the asides."),
      onSuccess: ({ value }) =>
        h.section(
          h.h1("Asides"),
          value.length === 0
            ? h.p.class("muted").children("No questions yet. Ask one in Telegram with /ask, e.g. /ask is vjetra from vjetar?")
            : h.ul.class("asides").children(
                value.map((a) =>
                  h.li.key(String(a.id)).children(
                    h.div.class("muted").children(when(a.createdAt)),
                    h.p.class("question").children(a.question),
                    a.context ? h.blockquote.class("context").children(a.context) : null,
                    h.p.class("answer").children(a.answer),
                  ),
                ),
              ),
        ),
    }),
});

export const AsidesPage = AsidesPageNoDeps.pipe(Component.provide(ListAsides.layer.pipe(Layer.provide(Api.layerHttp))));
