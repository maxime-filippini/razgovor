# Agent notes

- The design is in `docs/SPEC.md`. Follow it. If you need to change a decision there, update the spec in the same change and say why.
- Single user, permanently. Build it fast. Do not add multi-tenancy, extra services or abstractions the spec doesn't ask for.
- Use Effect 4 throughout, Alchemy v2 for all infra (`alchemy.run.ts`, no hand-written wrangler config), and Effect UI for the web app.
- `upstream/` is git-ignored and holds shallow clones of `Effect-TS/effect` and `alchemy-run/alchemy`. Read them for APIs and patterns, especially `upstream/alchemy/examples/cloudflare-*` and `upstream/effect/packages/{effect,ai}`. Treat them as reference only: never edit them, run their scripts or install from them. To refresh: `git -C upstream/<name> pull --depth 1`. If they are missing, clone them again with `git clone --depth 1`.
- Never commit secrets. Secrets go through Alchemy secrets or `.env` (ignored).
- Commit messages carry no Claude/Anthropic co-author trailer.
