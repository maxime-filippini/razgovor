/**
 * The web app's Worker, behind Cloudflare Access: serves the build and
 * answers `/api/*` by calling the Bot Worker's `api` RPC method over a
 * service binding. It also checks the Access identity itself and fails
 * closed, so a misconfigured Access application never exposes the data.
 */
import type * as cf from "@cloudflare/workers-types";

type ApiRequest =
  | { readonly op: "mistakes" }
  | { readonly op: "lessons" }
  | { readonly op: "lesson"; readonly id: string }
  | { readonly op: "submitLesson"; readonly id: string; readonly answers: ReadonlyArray<string> }
  | { readonly op: "vocab" };

interface Env {
  readonly ASSETS: cf.Fetcher;
  readonly BOT: { api(request: ApiRequest): Promise<unknown> };
  readonly ACCESS_EMAIL: string;
  /** `dev.access` simulation under `alchemy dev`. */
  readonly ALCHEMY_DEV_ACCESS?: { identity?: { email?: string } };
}

interface AccessContext {
  getIdentity(): Promise<{ email?: string } | undefined>;
}

const identityEmail = async (ctx: cf.ExecutionContext, env: Env) => {
  const access = (ctx as cf.ExecutionContext & { access?: AccessContext }).access;
  if (access) return (await access.getIdentity())?.email;
  return env.ALCHEMY_DEV_ACCESS?.identity?.email;
};

const json = (body: unknown, status = 200) => Response.json(body, { status });

const api = async (request: Request, env: Env, path: string): Promise<Response> => {
  const lesson = /^\/api\/lessons\/([^/]+)(\/submit)?$/.exec(path);
  if (request.method === "GET" && path === "/api/mistakes") return json(await env.BOT.api({ op: "mistakes" }));
  if (request.method === "GET" && path === "/api/lessons") return json(await env.BOT.api({ op: "lessons" }));
  if (request.method === "GET" && path === "/api/vocab") return json(await env.BOT.api({ op: "vocab" }));
  if (lesson && request.method === "GET" && !lesson[2]) {
    const result = await env.BOT.api({ op: "lesson", id: decodeURIComponent(lesson[1]!) });
    return result === null ? json({ error: "not found" }, 404) : json(result);
  }
  if (lesson && request.method === "POST" && lesson[2]) {
    const body = (await request.json().catch(() => null)) as { answers?: unknown } | null;
    const answers = Array.isArray(body?.answers) ? body.answers.map((a) => String(a).slice(0, 500)) : null;
    if (!answers) return json({ error: "expected { answers: string[] }" }, 400);
    const result = (await env.BOT.api({ op: "submitLesson", id: decodeURIComponent(lesson[1]!), answers })) as {
      error?: string;
    };
    return json(result, result.error === "not found" ? 404 : result.error ? 503 : 200);
  }
  return json({ error: "not found" }, 404);
};

export default {
  async fetch(request: Request, env: Env, ctx: cf.ExecutionContext): Promise<Response> {
    const email = await identityEmail(ctx, env).catch(() => undefined);
    const allowed = env.ACCESS_EMAIL?.trim().toLowerCase();
    if (!email || !allowed || email.toLowerCase() !== allowed) return new Response("Forbidden", { status: 403 });
    const path = new URL(request.url).pathname;
    if (path.startsWith("/api/")) return api(request, env, path);
    return env.ASSETS.fetch(request as never) as unknown as Response;
  },
};
