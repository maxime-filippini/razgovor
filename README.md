# Razgovor

A Croatian conversation partner on Telegram, plus a small web app for corrections, weekend lessons and vocabulary. For one user.

The design is in [docs/SPEC.md](docs/SPEC.md).

## Commands

Run from the repo root (Bun workspace):

- `bun install`
- `bun run typecheck` and `bun run test`
- `bun run dev` runs both Workers locally with `alchemy dev`; `bun run deploy` deploys to the `prod` stage. Both read `.env` (see `.env.example`) and use the Alchemy profile `razgovor`, which holds this project's own Cloudflare API token (Workers plus Access: Apps and Policies Edit, Organizations Read). Create it once with `bunx alchemy profile create razgovor` and `bunx alchemy profile edit --profile razgovor --add Cloudflare`.
- Custom domains are optional: set `APP_DOMAIN` and `BOT_DOMAIN` in `.env` (hostnames in a Cloudflare zone of the account) and redeploy. The `workers.dev` URLs stay on. After changing `BOT_DOMAIN`, point Telegram at it with `curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://$BOT_DOMAIN/admin/webhook`, and set `APP_URL=https://$APP_DOMAIN` so the lesson message links there.
- `GET /admin/vocab` lists every word and phrase with its note, and `GET /admin/asides` every /ask question and answer (the web app shows the same, behind Access).
- To drop a stored mistake that wasn't one: `GET /admin/mistakes` lists them with their ids, then `DELETE /admin/mistakes/<id>` removes it and takes it out of its pattern's count (both with `Authorization: Bearer $ADMIN_TOKEN`).
- `bun run login`, then `bun run push-tokens <bot-url>`, hands ChatGPT tokens to the bot.
