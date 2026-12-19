/**
 * The web app's Worker, behind Cloudflare Access: serves the build and
 * answers `RazgovorApi` (`/api/*`) by calling the Bot Worker's RPC methods
 * over a service binding. It also checks the Access identity itself (the
 * signed Access JWT, see access.ts) and fails closed, so a misconfigured
 * Access application never exposes the data.
 */
import type * as cf from "@cloudflare/workers-types";
import type { Aside, Lesson, LessonSummary, Mistakes, VocabWord } from "@razgovor/api/Api";
import { LessonNotFound, ModelUnavailable, RazgovorApi } from "@razgovor/api/Api";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { verifyAccessJwt } from "./access.ts";

/** The Bot Worker's RPC methods (infra/src/Bot.ts). */
interface Bot {
  mistakes(): Promise<Mistakes>;
  lessons(): Promise<ReadonlyArray<LessonSummary>>;
  lesson(id: string): Promise<Lesson | null>;
  submitLesson(
    id: string,
    answers: ReadonlyArray<string>,
  ): Promise<{ _tag: "Graded"; lesson: Lesson } | { _tag: "NotFound" } | { _tag: "ModelUnavailable" }>;
  vocab(): Promise<ReadonlyArray<VocabWord>>;
  asides(): Promise<ReadonlyArray<Aside>>;
}

interface Env {
  readonly ASSETS: cf.Fetcher;
  readonly BOT: Bot;
  readonly ACCESS_EMAIL: string;
  /** The Access application's audience tag; the JWT must be issued for it. */
  readonly ACCESS_AUD?: string;
  /** e.g. `myteam.cloudflareaccess.com`, which issues and signs the JWT. */
  readonly ACCESS_TEAM_DOMAIN?: string;
  /** `dev.access` simulation under `alchemy dev`. */
  readonly ALCHEMY_DEV_ACCESS?: { identity?: { email?: string } };
}

interface AccessContext {
  getIdentity(): Promise<{ email?: string } | undefined>;
}

/** The email Access let in, or why there is none. */
const identity = async (
  request: Request,
  ctx: cf.ExecutionContext,
  env: Env,
): Promise<{ email?: string | undefined; reason?: string | undefined }> => {
  const access = (ctx as cf.ExecutionContext & { access?: AccessContext }).access;
  if (access) {
    const email = (await access.getIdentity().catch(() => undefined))?.email;
    if (email) return { email };
  }
  if (env.ALCHEMY_DEV_ACCESS) return { email: env.ALCHEMY_DEV_ACCESS.identity?.email, reason: "no dev identity" };
  if (!env.ACCESS_AUD || !env.ACCESS_TEAM_DOMAIN) return { reason: "no ACCESS_AUD or ACCESS_TEAM_DOMAIN" };
  const verified = await verifyAccessJwt(request, { teamDomain: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD });
  return verified.ok ? { email: verified.email } : { reason: verified.reason };
};

/** An RPC call; a rejected call is a defect (500). */
const rpc = <A>(call: () => Promise<A>) => Effect.promise(call);

const apiLayer = (bot: Bot) =>
  HttpApiBuilder.layer(RazgovorApi).pipe(
    Layer.provide(
      HttpApiBuilder.group(RazgovorApi, "data", (handlers) =>
        handlers
          .handle("mistakes", () => rpc(() => bot.mistakes()))
          .handle("lessons", () => rpc(() => bot.lessons()))
          .handle("lesson", ({ params }) =>
            rpc(() => bot.lesson(params.id)).pipe(
              Effect.flatMap((lesson) => (lesson ? Effect.succeed(lesson) : Effect.fail(new LessonNotFound({ id: params.id })))),
            ),
          )
          .handle("submitLesson", ({ params, payload }) =>
            rpc(() => bot.submitLesson(params.id, payload.answers)).pipe(
              Effect.flatMap((result): Effect.Effect<Lesson, LessonNotFound | ModelUnavailable> => {
                switch (result._tag) {
                  case "Graded":
                    return Effect.succeed(result.lesson);
                  case "NotFound":
                    return Effect.fail(new LessonNotFound({ id: params.id }));
                  case "ModelUnavailable":
                    return Effect.fail(new ModelUnavailable({ message: "The model is unavailable right now. Try again later." }));
                }
              }),
            ),
          )
          .handle("vocab", () => rpc(() => bot.vocab()))
          .handle("asides", () => rpc(() => bot.asides())),
      ),
    ),
    // HttpApiBuilder serves no files here; it only needs these services to exist.
    Layer.provide([HttpPlatform.layer, Etag.layer, Path.layer]),
    Layer.provide(FileSystem.layerNoop({})),
  );

/** Built on the first API request; the binding is the same for the isolate's lifetime. */
let api: ReturnType<typeof makeHandler> | undefined;
const makeHandler = (bot: Bot) => HttpRouter.toWebHandler(apiLayer(bot), { disableLogger: true }).handler;

export default {
  async fetch(request: Request, env: Env, ctx: cf.ExecutionContext): Promise<Response> {
    const { email, reason: noIdentity } = await identity(request, ctx, env);
    const allowed = env.ACCESS_EMAIL?.trim().toLowerCase();
    if (!email || !allowed || email.toLowerCase() !== allowed) {
      // Say which check failed, never the addresses, so a refusal can be told apart from Access's own.
      const reason = !allowed ? "no ACCESS_EMAIL" : !email ? (noIdentity ?? "no Access identity") : "email not allowed";
      console.warn(`razgovor: refused ${JSON.stringify({ reason, jwt: request.headers.has("cf-access-jwt-assertion") })}`);
      return new Response(`Forbidden (Razgovor: ${reason})`, { status: 403 });
    }
    if (new URL(request.url).pathname.startsWith("/api/")) {
      api ??= makeHandler(env.BOT);
      return api(request);
    }
    return env.ASSETS.fetch(request as never) as unknown as Response;
  },
};
