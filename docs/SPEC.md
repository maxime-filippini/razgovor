# Razgovor: spec

A Croatian conversation partner that texts me on Telegram during the day, plus a small web app for corrections, weekend lessons and vocabulary.

Status: agreed design, 2026-12-18. Nothing is built yet.

## Who and why

- One user, me, permanently. Never multi-tenant. Build it fast and do not over-engineer.
- Level: about A2, but rusty. I've forgotten a lot of grammar. Vocabulary is the main blocker.
  - **Decision: the level is a stored setting** (CEFR A1–C2, default A2), not a constant in the prompts. Every prompt that mentions my level reads it. I change it with `/level B1` in Telegram or `POST /admin/level`. Nothing assesses or changes it automatically; an agent may assess my level later and set it.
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
- **Commands:** `/pause <duration>` (e.g. `/pause 2d`), `/resume`, `/level [A1–C2]`, `/consent [off]`, `/save <word or phrase>` and `/ask <question>` (alias `/aside`). They are registered with Telegram (`setMyCommands`, scoped to my chat) so typing "/" shows them; the bot re-registers the list whenever it changes.
- **Corrections in chat:** mostly **recasts** (reply using the correct form, the way a native friend would). Add a short inline note only for errors that block understanding or keep repeating.
- **Texting, not writing:** I type on my phone, so my messages are judged the way a Croatian texts a friend. Capital letters, punctuation and missing diacritics (č, ć, š, ž, đ) are never mistakes, in chat or in the analysis.
  - **Decision: diacritics are taught by example.** When I type a word without its diacritics, Petra uses that word, spelled correctly, in her reply, with no comment. She does this for every word she hasn't already shown me this way. The analysis lists such words; the ones Petra actually used are stored in a "shown" list (the latest 200), which her prompt receives, so she stops repeating them. Why: the first analysis on my phone flagged "dobro jutro" as two mistakes (no capital letter, no "!"), which is noise and buries real errors.
- **Getting unstuck:**
  - I can drop an English word mid-sentence ("Jučer sam bio u *hardware store*…"). The bot recasts it with the Croatian word, which becomes a new vocab item.
  - Inline buttons under each bot message: 🇬🇧 translate, 💡 hint (suggests words for my reply), 🐢 simpler.
- **Asides:** `/ask <question in English>` steps out of the conversation, e.g. "/ask is vjetra from vjetar?". A tutor (not Petra) answers in English, briefly. The question is about the message I replied to, or else the last 💡/🇬🇧/🐢 output from the past 30 minutes. The last few chat messages are given as context too.
  - Asides stay out of the conversation: they are not chat messages, so Petra never sees them and the analysis never reads them.
  - The word or phrase the question is about (0–2) is saved to the vocab with a note, as with `/save`, and listed under the answer.
  - Every question and answer is logged and shown on the **Asides** page.

### 2. Vocabulary loop

- Each word or phrase has a state: `new → shaky → solid`.
- **Seed deck:** about 300 words and phrases for family life, generated once by the model and committed as an editable JSON file in the repo. Topics: family members, food and cooking, holidays and celebrations, home, small talk, health. Prefer useful phrases ("Dobar tek!" / "Enjoy your meal!") over single words. Early chats steer toward these topics.
- **Target words:** each reply gets 3–5 target words in context (misused, shaky, or due for review). The bot must either **use them naturally** (I see them in use) or **ask something whose answer needs them** (I'm pushed to use them). Each correct use promotes the word.
- **Phrases, not only words:** idioms, expressions and set phrases ("nema veze", "ovakvo vrijeme") are learned too.
  - **Decision: a phrase is a vocab entry with `kind = phrase`, not a separate table.** Phrases go through the same loop as words (states, target words, quizzes, use tracked by the analysis); only the web app shows them on their own page. Why: the first `/save ovakvo vrijeme` was reduced to the single word "ovakav", and I want to learn expressions as expressions.
  - Petra uses common everyday expressions now and then (not rare, old-fashioned or regional idioms).
- **Saving words myself:** `/save ovakvo vrijeme` adds a word or phrase I saw. Several words are always saved as a phrase, never reduced to one word (a reflexive verb with "se" counts as one word). The model (with Petra's message it came from as context) gives its general form (dictionary form for a word; for a phrase, the same words in their quoted form), its meaning (for an idiom, what it means, not word for word), and a short note: for a phrase, its literal meaning and when people say it; gender and key forms of each word, how they agree, and one more example. The bot replies with that entry, and the Vocab or Phrases page shows the note. Saving an existing entry updates its meaning, note and kind.
  - Without `/save`, the vocab grows only from the analysis: the Croatian for English words I drop in, and up to 2 useful words or expressions per Petra reply (an expression is preferred when there is one).
- **Quizzes:** due words also arrive as occasional one-line Telegram quizzes. This is light spaced repetition; there is no separate flashcard app.

### 3. Per-message analysis

- After the bot replies to a message of mine, a background step uses structured output (an Effect `Schema`) to extract:
  - mistakes: original, correction, category (case, aspect, word order…), short explanation (only errors a native texting casually wouldn't make);
  - words typed without their diacritics (practice, not mistakes);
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

Five views: **Mistakes**, **Lessons**, **Vocab**, **Phrases** and **Asides**. Nothing else in v1.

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
- **Infra: [Alchemy](https://alchemy.run) v2** (`alchemy` and `@alchemy.run/cloudflare`, Effect-native). It defines the Worker, the Durable Object binding, cron triggers, secrets and the static web app in `infra/alchemy.run.ts`. No hand-written `wrangler.toml`. Useful docs:
  - [Getting started](https://alchemy.run/getting-started), [Cloudflare setup](https://alchemy.run/cloudflare/setup)
  - [Workers](https://alchemy.run/cloudflare/compute/workers), [Durable Objects](https://alchemy.run/cloudflare/compute/durable-objects), [Cron](https://alchemy.run/cloudflare/messaging/cron)
  - [Secrets and env](https://alchemy.run/cloudflare/security/secrets-env), [Vite website](https://alchemy.run/cloudflare/frontend/vite)
  - [State store](https://alchemy.run/state-store), [Local development](https://alchemy.run/cloudflare/local-development), [Index (llms.txt)](https://alchemy.run/llms.txt)
  - Closest examples in the clone: `upstream/alchemy/examples/cloudflare-agents` (an Agents SDK `Agent` bound with `Cloudflare.DurableObject("X", { className })` behind `Cloudflare.Website.Vite`), `cloudflare-durable-object-sql`, `cloudflare-foldkit-spa`, `cloudflare-secrets-store`.
- **Repo layout: a Bun workspace.**
  - **Decision: anything that imports Alchemy lives in `infra/`; nothing else does.** That is the stack (`infra/alchemy.run.ts`) and the thin Cloudflare entry points (`infra/src/Bot.ts`, `infra/src/Razgovor.ts`). The application code underneath is plain Effect, so it runs and tests without Cloudflare.
  - `apps/` holds one folder per deploy unit: `apps/bot` (Razgovor's logic, prompts, seed deck and the Bot Worker's HTTP routes) and `apps/web` (the Effect UI app and its Worker).
  - `packages/` holds libraries: `domain` (pure rules: words, targets, time, pause, level, quiz, reply log), `db` (all SQL), `api` (the web API contract), `chatgpt` (sign-in and the `LanguageModel` layer) and `telegram`.
  - `tools/` holds CLI scripts run from the repo root (`login`, `push-tokens`, `spike`, `gen-deck`, `fake-telegram`).
  - Shared dependency versions live in the root `package.json` catalog. `.env` stays at the root; `infra`'s scripts pass it to Alchemy with `--env-file ../.env`.
- **Runtime:** two Workers and **one Durable Object** holding everything in its built-in SQLite. No D1, no KV.
  - **Decision: the DO is Alchemy's Effect-native `Cloudflare.DurableObject` (`infra/src/Razgovor.ts`, hosting `apps/bot`), not an Agents SDK `Agent`.** It gives the same two things the Agent was for: SQLite (`Cloudflare.SqlMigrations("../packages/db/migrations")`, applied on activation) and durable scheduling (`Alchemy.makeCallback`, kept in the DO's storage and fired from its alarm, transactional with SQLite). On top, everything is Effect with typed RPC from the Worker, and there is no `agents` dependency or decorator class.
  - **Decision: two Workers, because Cloudflare Access covers a whole Worker** and the Telegram webhook must stay public.
    - `Bot` (`infra/src/Bot.ts`, public) hosts the DO and serves the Telegram webhook and the admin endpoints (`apps/bot/src/http.ts`), the hourly cron, and RPC methods for the web app.
    - `App` (`apps/web`, Effect UI, behind Access) serves the static UI and the web API, which it answers by calling `Bot`'s RPC methods over a service binding.
  - **Decision: HTTP goes through Effect's router, not hand-written path matching.** `Bot` uses `HttpRouter`. The web API is an `HttpApi` (`packages/api`) that `App` serves with `HttpApiBuilder` and the browser calls with the typed `HttpApiClient`, so the request and response schemas are written once.
  - **Decision: SQL goes through Effect SQL with Schema-decoded rows** (`packages/db`). Production uses `@effect/sql-sqlite-do` on the DO's storage; tests run the same queries and migrations on `node:sqlite` (`@effect/sql-sqlite-node`). Names are camelCase in TypeScript and snake_case in SQL. JSON columns decode through their schemas.
  - The webhook only checks the secret header and queues the update in the DO (`inbox` table, deduplicated by `update_id`), then answers at once. A durable `inbox` callback processes the queue in order, so a slow model call never makes Telegram retry. A failed update is logged and marked done, never retried forever.
  - **Scheduling:** an hourly Worker cron calls the DO's `tick`. Each local day it plans the 3 opener slots as durable callbacks. On the first tick of a week it generates the character's timeline. On Friday from 18:00 local it builds the lessons and schedules the Saturday 09:00 message. All of these need the background-use opt-in. A slot becomes a one-line quiz (template, no model call) with 40% chance when a word is due, at most once a day; the next message I send answers it.
- **Model:** OpenAI Responses API paid by my **ChatGPT plan** through ["Sign in with ChatGPT"](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt) plan usage. No API-key billing.
  - I sign in once locally ([self-hosted guide](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms)) and hand the tokens to the DO through an authenticated admin endpoint.
    - Sign-in is the documented OAuth authorization-code + PKCE flow against `auth.openai.com`, with dynamic client registration (`client_id=dynamic_agent_client`, the issued `client_id` comes back on the callback) and scope `chatgpt.tokens.use.direct`. `tools/login.ts` does it in two steps (`start` prints the URL, `finish` takes the URL the browser lands on), because the redirect goes to `127.0.0.1:1455` and the bot is built on a headless host. The Codex CLI's own tokens do not work for this: they lack that scope.
    - Inference goes to `https://api.openai.com/v1/responses` with the access token as a bearer key. Models come from `GET /v1/models` (`visibility: "list"`); the model is chosen per job.
    - **Decision: each job has its own model and reasoning effort** (`apps/bot/src/models.ts`), following [docs/research/chatgpt-models.md](research/chatgpt-models.md). `gpt-6.1-terra` (fast, natural writing) at `low` for replies, openers and the buttons, and at `medium` for Petra's week and the conversation summary. `gpt-6.2-sol` at `medium` for the analysis and grading, and at `high` for lessons, because judging Croatian grammar matters most there. No Astra: it costs 4× Sol's plan usage and nothing here needs it. Every call sets the effort explicitly, because the defaults differ by model. Changing a job's model is a code change and a deploy.
    - No published data covers Croatian quality, so the research suggests a small comparison on my own messages later; the table is the place to apply its result.
    - **Background use needs a one-time opt-in.** The [Sign in with ChatGPT Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) §3.1 say to "obtain express consent before background use". The DO keeps a `background_consent` flag that I set once (`/consent` in Telegram, or the admin endpoint). Scheduled model calls (openers, follow-ups, quizzes, timeline events, weekend lessons) run only when it is set. Replying to a message I just sent is foreground use and always allowed.
  - The DO is the **only** token refresher: tokens last about an hour, and refresh tokens rotate on every refresh, so refreshes must be serialized and persisted atomically.
  - Request constraints ([preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)): `store: false`, `stream: true`; no `temperature`, `max_output_tokens`, `previous_response_id` or `system` role (use `instructions`); own function tools only.
  - Put the model behind a single Effect `LanguageModel` layer, so switching to an API key or a home VM later is a one-layer change.
  - Spike result (2026-12-18): works. `LanguageModel.streamText` and `LanguageModel.generateObject` (structured output through `text.format` JSON schema) both succeed through `@effect/ai-openai` 4.2.1 with a plan token. The layer (`packages/chatgpt/src/PlanModel.ts`) supplies its own `OpenAiClient`: it reads the token per request, forces `store: false`, strips the forbidden fields, moves system messages into `instructions`, serves non-streamed calls from the stream, and turns `response.failed` / `error` events into failures.
  - Handle these errors gracefully: 429 `subscription_sharing_usage_limit_exceeded` (plan usage is shared with Codex: Plus has a 5-hour and a weekly limit, Pro a weekly one), 401 and 403. When the model is unavailable, the bot stays quiet; it does not crash or spam.
- **Web UI: [Effect UI](https://ui.effect.website/)** (`effect/ui`, `effect/ui/html`, `effect/ui/kit`), built with Vite into static files served by the Worker. It is in public preview, so if it breaks, the three views are cheap to rewrite.
- **Auth:** Cloudflare Access in front of the web app (allowlist: my email). The Telegram webhook checks Telegram's secret-token header and ignores every chat ID except mine. Until `TELEGRAM_CHAT_ID` is set, the bot only replies to anyone with their chat ID (setup mode).
  - **Decision: `App` also checks the identity itself, by verifying the Access JWT, and fails closed.** Access adds a signed JWT (`Cf-Access-Jwt-Assertion`) to every request it lets through. `App` verifies its RS256 signature against the team's keys (`https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs`) and checks the audience (the Access application's AUD), the issuer and the expiry. It then compares the email claim to `ACCESS_EMAIL`. Why: deployed Workers don't get `ctx.access`, which is the only thing Alchemy's `dev.access` simulates. Using the JWT is Cloudflare's documented check, and it keeps the data safe if the Access application is ever misconfigured. The Access application is declared explicitly in `infra/alchemy.run.ts`, so its AUD can be passed to `App`.
  - **Decision: the admin endpoints (`/admin/*` on `Bot`) use a bearer `ADMIN_TOKEN` instead of Access.** My scripts (`tools/push-tokens.ts`) call them, and a script can't get through the Access login page without extra service-token setup. The token is a 192-bit random secret, compared in constant time.
- **Secrets:** the Telegram bot token, webhook secret, admin token and my chat ID go in `.env` (git-ignored, see `.env.example`); Alchemy binds them as Worker secrets at deploy. The OpenAI tokens live only in DO storage: `tools/push-tokens.ts` hands them over once and renames the local copy, so the DO is the only refresher.
  - **Decision: the OpenAI tokens stay in the Durable Object.** The [Sign in with ChatGPT Terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) §3.1 say: "Any persistent storage of Authentication Tokens must be local and under the user's control, not in a remote or managed environment", and requests must come from "the user's local runtime or a remote runtime only that user controls". A DO on my own Cloudflare account is a runtime only I control, but it is a managed environment. I accept that knowingly: I am the only user, and the tokens are mine, used only by my own app. Fallback if OpenAI objects: a small token and model proxy on a home VM, behind the same `LanguageModel` layer.

## Risks

- **ChatGPT plan policy:** the docs clearly cover "open-source tools and personal projects that run locally". A "paid or remotely hosted app" should use OpenAI's interest form. The repo is now **public** (open source), but the bot runs on Workers, so token storage is still outside the clearly covered cases; see the token decision under Secrets. Options if that becomes a problem: fill in the interest form, or move the token and model calls to a home VM. The `LanguageModel` layer keeps either cheap.
- **Public repo:** never commit secrets, tokens, chat IDs or personal data, including in tests, fixtures and the seed deck. Local credentials live in `.secrets/` (git-ignored).
- **`effect/ai` with plan tokens:** proven by the spike (see Model above).
- **Effect UI and Alchemy v2 are both pre-release.** Pin versions and upgrade on purpose.

## Suggested build order

1. Spike: the ChatGPT-plan call through Effect, locally.
2. Alchemy stack: Worker + DO + secrets, deployed. Telegram webhook echo.
3. Conversation: persona prompt, memory tables, replies, inline buttons, English-word capture.
4. Analysis pass, vocab states, target words, seed deck.
5. Scheduler: openers, follow-ups, pause/resume, reply logging, quizzes.
6. Weekend lessons (cron) and the Effect UI web app behind Access.
