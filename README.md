# Razgovor

A Croatian conversation partner on Telegram, plus a small web app for corrections, weekend lessons and vocabulary. For one user.

The design is in [docs/SPEC.md](docs/SPEC.md).

## Commands

Run from the repo root (Bun workspace):

- `bun install`
- `bun run typecheck` and `bun run test`
- `bun run dev` runs both Workers locally with `alchemy dev`; `bun run deploy` deploys. Both read `.env` (see `.env.example`).
- `bun run login`, then `bun run push-tokens <bot-url>`, hands ChatGPT tokens to the bot.
