import { Schema } from "effect";
import { Head, Router, UiSchema } from "effect/ui";
import { Html, HtmlHead } from "effect/ui/html";
import { AsidesPage } from "./pages/Asides.ts";
import { LessonPage } from "./pages/Lesson.ts";
import { LessonsPage } from "./pages/Lessons.ts";
import { MistakesPage } from "./pages/Mistakes.ts";
import { PhrasesPage, VocabPage } from "./pages/Vocab.ts";
import { AppRoute } from "./routes.ts";

export const AppMessage = UiSchema.TaggedEnum({ ChangedRoute: { route: AppRoute } });

export const App = Html.component({
  name: "App",
  props: Schema.Struct({ route: AppRoute }),
  model: Schema.Struct({ route: AppRoute }),
  message: AppMessage,
}).make({
  init: ($) => ({ route: $.props.route }),
  update: (_, message) => AppMessage.match(message, { ChangedRoute: ({ route }) => ({ route }) }),
  subscriptions: ({ model }) => [Router.subscription(AppRoute, model.route, (route) => AppMessage.ChangedRoute({ route }))],
  head: () => [Head.titleTemplate((title) => `${title} · Razgovor`), HtmlHead.lang("en")],
  view: (h, { route }) => {
    const tab = (label: string, href: string, active: boolean) =>
      h.a.attr("href", href).class(active && "active").children(label);
    return h.div.class("shell").children(
      h.nav(
        h.span.class("brand").children("Razgovor"),
        tab("Mistakes", AppRoute.Mistakes.href(), route._tag === "Mistakes"),
        tab("Lessons", AppRoute.Lessons.href(), route._tag === "Lessons" || route._tag === "Lesson"),
        tab("Vocab", AppRoute.Vocab.href(), route._tag === "Vocab"),
        tab("Phrases", AppRoute.Phrases.href(), route._tag === "Phrases"),
        tab("Asides", AppRoute.Asides.href(), route._tag === "Asides"),
      ),
      h.main(
        AppRoute.match(route, {
          Mistakes: (r) => MistakesPage(h, { key: AppRoute.printPath(r) }),
          Lessons: (r) => LessonsPage(h, { key: AppRoute.printPath(r) }),
          Lesson: (r) => LessonPage(h, { key: AppRoute.printPath(r), props: { id: r.params.id } }),
          Vocab: (r) => VocabPage(h, { key: AppRoute.printPath(r) }),
          Phrases: (r) => PhrasesPage(h, { key: AppRoute.printPath(r) }),
          Asides: (r) => AsidesPage(h, { key: AppRoute.printPath(r) }),
          NotFound: () => h.p("Page not found."),
        }),
      ),
    );
  },
});
