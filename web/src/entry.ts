import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";
import { App } from "./App.ts";
import { AppRoute } from "./routes.ts";

// Hash routes: the Saturday Telegram message links to /#/lessons.
const Main = BrowserHost.mount(App, Router.props(AppRoute), document.getElementById("app")!).pipe(
  Layer.provide([BrowserRouter.layerHash({ routes: AppRoute }), FetchHttpClient.layer]),
);

Layer.launch(Main).pipe(Effect.runFork);
