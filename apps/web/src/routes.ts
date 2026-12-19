import { Schema } from "effect";
import { Route } from "effect/ui";

export const AppRoute = Route.union({
  Mistakes: Route.make("/"),
  Lessons: Route.make("/lessons"),
  Lesson: Route.make("/lessons/:id", { params: { id: Schema.String } }),
  Vocab: Route.make("/vocab"),
  Phrases: Route.make("/phrases"),
  Asides: Route.make("/asides"),
  NotFound: Route.make("/*"),
});
