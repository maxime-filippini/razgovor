# Agent notes

- The design is in `docs/SPEC.md`. Follow it. If you need to change a decision there, update the spec in the same change and say why.
- Single user, permanently. Build it fast. Do not add multi-tenancy, extra services or abstractions the spec doesn't ask for.
- Use Effect 4 throughout, Alchemy v2 for all infra (`infra/alchemy.run.ts`, no hand-written wrangler config), and Effect UI for the web app.
- The repo is a Bun workspace: `infra/` (everything that imports Alchemy, and nothing else), `apps/` (one folder per deploy unit), `packages/` (libraries) and `tools/` (CLI scripts). See "Repo layout" in the spec. Run commands from the root: `bun run typecheck`, `bun run test`, `bun run dev`.
- Use Effect's `HttpRouter`/`HttpApi` for HTTP and Effect SQL with Schemas for data, not hand-written routing or raw SQL strings.
- `upstream/` is git-ignored and holds shallow clones of `Effect-TS/effect` and `alchemy-run/alchemy`. Read them for APIs and patterns, especially `upstream/alchemy/examples/cloudflare-*` and `upstream/effect/packages/{effect,ai}`. Treat them as reference only: never edit them, run their scripts or install from them. To refresh: `git -C upstream/<name> pull --depth 1`. If they are missing, clone them again with `git clone --depth 1`.
- Never commit secrets. Secrets go through Alchemy secrets or `.env` (ignored).
- Commit messages carry no Claude/Anthropic co-author trailer.
