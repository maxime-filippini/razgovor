# Razgovor: spec

A Croatian conversation partner that texts me on Telegram during the day, plus a small web app for corrections, weekend lessons and vocabulary.

Status: agreed design, 2026-12-18. Nothing is built yet.

## Who and why

- One user, me, permanently. Never multi-tenant. Build it fast and do not over-engineer.
- Level: about A2, but rusty. I've forgotten a lot of grammar. Vocabulary is the main blocker.
- Goal: talking with my partner's family (in-laws).
- The bot is a **conversation partner, not a teacher**. Teaching happens asynchronously in the web app.

## Features (v1)

### 1. The partner on Telegram

- **Character:** a 30-year-old friend of my partner's family who works in finance in Zagreb. Warm and a bit nosy. Speaks **standard Croatian**, informal *ti*. The implementer picks the name and gender. The personality lives in a system prompt.
- **Croatian only.** No English in the bot's own voice.
- **Memory** (no vector DB; everything fits in the prompt):
  - the last ~30 messages verbatim;
  - a rolling summary of older conversation;
  - a **facts list** about me, extracted automatically (e.g. "svekrva = Marija, birthday in May");
  - the **character's own timeline**: a few life events generated each week so the character has news of their own.
- **Proactive cadence:** 3 openers a day at random times between 08:00 and 21:00 in my timezone (config). It also follows up on things I said ("Kako je prošao sastanak?" / "How did the meeting go?").
- **Commands:** `/pause <duration>` (e.g. `/pause 2d`) and `/resume`.
- **Corrections in chat:** mostly **recasts** (reply using the correct form, the way a native friend would). Add a short inline note only for errors that block understanding or keep repeating.
- **Getting unstuck:**
  - I can drop an English word mid-sentence ("Jučer sam bio u *hardware store*…"). The bot recasts it with the Croatian word, which becomes a new vocab item.
  - Inline buttons under each bot message: 🇬🇧 translate, 💡 hint (suggests words for my reply), 🐢 simpler.

### 2. Vocabulary loop

- Each word or phrase has a state: `new → shaky → solid`.
- **Seed deck:** about 300 words and phrases for family life, generated once by the model and committed as an editable JSON file in the repo. Topics: family members, food and cooking, holidays and celebrations, home, small talk, health. Prefer useful phrases ("Dobar tek!" / "Enjoy your meal!") over single words. Early chats steer toward these topics.
- **Target words:** each reply gets 3–5 target words in context (misused, shaky, or due for review). The bot must either **use them naturally** (I see them in use) or **ask something whose answer needs them** (I'm pushed to use them). Each correct use promotes the word.
- **Quizzes:** due words also arrive as occasional one-line Telegram quizzes. This is light spaced repetition; there is no separate flashcard app.

### 3. Per-message analysis

- After the bot replies to a message of mine, a background step uses structured output (an Effect `Schema`) to extract:
  - mistakes: original, correction, category (case, aspect, word order…), short explanation;
  - vocab used, correctly or not;
  - new words introduced.
- It updates word states and the next turn's target words.

### 4. Weekend lessons

- Built by a cron job every Friday evening from the week's mistakes, grouped by pattern. A Telegram message on Saturday morning links to them.
- 2–3 lessons. Each lesson covers one recurring pattern and has:
  - a short explanation;
  - **my own sentences** from the week, corrected;
  - 5–8 exercises (cloze, EN→HR translation), graded by the model when I submit.
- Grades feed back into word and pattern states.

### 5. Web app

Three views: **Mistakes**, **Lessons**, **Vocab**. Nothing else in v1.

### 6. Reply logging (data for the future accountability app)

- Every message the bot initiates gets an ID.
- Record sent-at, answered-at and latency.
- The first message I send after an opener, before the next opener, answers it. A Telegram reply-to on an older opener links to that opener instead.
- If I never answer, mark it `unanswered` when the next opener goes out. Openers during a pause are logged as `paused`.

## Out of scope for v1

- **Accountability app** and partner emails: a separate project that will read the reply logs.
- **Speaking:** Telegram voice notes. ChatGPT plan usage does not cover audio, so this needs separate speech-to-text (e.g. Whisper on Workers AI).
- **Conversation history in the web app** with tap-to-translate.

## Tech stack

- **Effect 4** (latest, `effect@4.2.x` at the time of writing), with exact versions pinned. Use Effect throughout: services, layers, `Schema`, and the AI modules (`effect/ai` plus the `@effect/ai-openai` provider; check the real import paths in `upstream/effect`).
- **Infra: [Alchemy](https://alchemy.run) v2** (`alchemy` and `@alchemy.run/cloudflare`, Effect-native). It defines the Worker, the Durable Object binding, cron triggers, secrets and the static web app in `alchemy.run.ts`. No hand-written `wrangler.toml`. Useful docs:
  - [Getting started](https://alchemy.run/getting-started), [Cloudflare setup](https://alchemy.run/cloudflare/setup)
  - [Workers](https://alchemy.run/cloudflare/compute/workers), [Durable Objects](https://alchemy.run/cloudflare/compute/durable-objects), [Cron](https://alchemy.run/cloudflare/messaging/cron)
  - [Secrets and env](https://alchemy.run/cloudflare/security/secrets-env), [Vite website](https://alchemy.run/cloudflare/frontend/vite)
  - [State store](https://alchemy.run/state-store), [Local development](https://alchemy.run/cloudflare/local-development), [Index (llms.txt)](https://alchemy.run/llms.txt)
  - Closest examples in the clone: `upstream/alchemy/examples/cloudflare-agents` (an Agents SDK `Agent` bound with `Cloudflare.DurableObject("X", { className })` behind `Cloudflare.Website.Vite`), `cloudflare-durable-object-sql`, `cloudflare-foldkit-spa`, `cloudflare-secrets-store`.
- **Runtime:** one Worker and **one Durable Object** holding everything in its built-in SQLite. No D1, no KV.
  - The DO is a Cloudflare Agents SDK `Agent` (one instance, mine), used for `schedule()` and SQLite; all logic inside it is written in Effect.
  - The Worker handles the Telegram webhook, the cron jobs (weekly lessons, timeline generation) and the web app's API, and serves the static UI.
  - If Alchemy's Effect-native `Cloudflare.DurableObject` turns out cleaner than the Agents SDK for this (alarms, SQLite), that swap is acceptable. Record why.
- **Model:** OpenAI Responses API paid by my **ChatGPT plan** through ["Sign in with ChatGPT"](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt) plan usage. No API-key billing.
  - I sign in once locally ([self-hosted guide](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms)) and hand the tokens to the DO through an authenticated admin endpoint.
  - The DO is the **only** token refresher: tokens last about an hour, and refresh tokens rotate on every refresh, so refreshes must be serialized and persisted atomically.
  - Request constraints ([preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)): `store: false`, `stream: true`; no `temperature`, `max_output_tokens`, `previous_response_id` or `system` role (use `instructions`); own function tools only.
  - Put the model behind a single Effect `LanguageModel` layer, so switching to an API key or a home VM later is a one-layer change.
  - Handle these errors gracefully: 429 `subscription_sharing_usage_limit_exceeded` (Plus shares a 5-hour window with Codex usage), 401 and 403. When the model is unavailable, the bot stays quiet; it does not crash or spam.
- **Web UI: [Effect UI](https://ui.effect.website/)** (`effect/ui`, `effect/ui/html`, `effect/ui/kit`), built with Vite into static files served by the Worker. It is in public preview, so if it breaks, the three views are cheap to rewrite.
- **Auth:** Cloudflare Access in front of the web app and the admin endpoint (allowlist: my email). The Telegram webhook checks Telegram's secret-token header and ignores every chat ID except mine.
- **Secrets:** the Telegram bot token, webhook secret and my chat ID go through Alchemy secrets. The OpenAI tokens live only in DO storage.

## Risks

- **ChatGPT plan policy:** the docs clearly cover "open-source tools and personal projects that run locally". A "paid or remotely hosted app" should use OpenAI's interest form. This repo is **private** and runs on Workers, so it falls outside the clearly covered cases. Options: fill in the interest form, make the repo public, or move the bot to a home VM. The `LanguageModel` layer keeps any of these cheap.
- **`effect/ai` with plan tokens:** not yet proven. **Spike this first**: one streamed Responses call through `@effect/ai-openai`, using the OAuth access token as the key, with the constraints above.
- **Effect UI and Alchemy v2 are both pre-release.** Pin versions and upgrade on purpose.

## Suggested build order

1. Spike: the ChatGPT-plan call through Effect, locally.
2. Alchemy stack: Worker + DO + secrets, deployed. Telegram webhook echo.
3. Conversation: persona prompt, memory tables, replies, inline buttons, English-word capture.
4. Analysis pass, vocab states, target words, seed deck.
5. Scheduler: openers, follow-ups, pause/resume, reply logging, quizzes.
6. Weekend lessons (cron) and the Effect UI web app behind Access.
