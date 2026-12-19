# Which OpenAI model and reasoning effort for Razgovor

Research note, 2026-12-19. All sources were read on 2026-12-19. **Doc** means OpenAI documents it; **Inference** means it is my reading and is not documented. No live API calls were made.

## Recommendation

| Job | Model · effort | Why |
| --- | --- | --- |
| 1. Chat reply | `gpt-6.1-terra` · `low` | OpenAI positions Terra for "clear, natural writing" and as fast. It costs half of Sol per token and supports `none`/`low`. |
| 2. Analysis (JSON) | `gpt-6.2-sol` · `medium` | Accuracy matters most here, and latency doesn't (it runs in the background). OpenAI's default starting point is "Sol at medium". |
| 3. Openers / follow-ups | `gpt-6.1-terra` · `low` | Same voice as chat. There are at most 3 a day. |
| 4. Weekly timeline (JSON) | `gpt-6.1-terra` · `medium` | Creative and runs once a week, so usage is negligible. |
| 5a. Lesson (JSON) | `gpt-6.2-sol` · `high` | The grammar explanation must be right, and this runs only a few times a week. |
| 5b. Grading | `gpt-6.2-sol` · `medium` | This is the same kind of judgement as the analysis. |
| 6. Buttons (translate / simpler / hint) | `gpt-6.1-terra` · `low` | The user is waiting for the result. `gpt-6-luna` · `low` is a candidate for *translate* only, because its output is English. |

**If one model must serve every job:** use `gpt-6.2-sol`, with effort set per job: `low` for chat, buttons and openers, and `medium` for analysis, grading and lessons. If effort must also be fixed, use `medium`, the documented default starting point, and accept slower replies. Don't use Astra as the default. It costs 4× Sol's credit rate, and nothing here needs a "hardest projects" model unless the test below shows Sol misjudging Croatian grammar.

Always set `reasoning.effort` explicitly. Defaults differ by model and are not documented for every model.

## Comparison of the four classes (newest generation of each)

| Class (newest slug) | OpenAI's positioning (Doc) | Speed in Codex (Doc, out of 4) | API $/1M in·out (Doc) | Codex credits per 1M in · cached · out (Doc) | Plus local messages per 5 h (Doc estimate) | API efforts (Doc) |
| --- | --- | --- | --- | --- | --- | --- |
| Astra (`gpt-6.3-astra`) | "Flagship model for your hardest projects"; complex coding, design, research | 2 (6 Astra; 6.3 not rated) | 8 · 40 | 200 · 10 · 1,000 | 18–150 | `low`…`max` (no `none`) |
| Sol (`gpt-6.2-sol`) | "Go-to model for everyday work"; "start with Sol at medium" | 3 (6.1 Sol; 6.2 not rated) | 2 · 10 | 50 · 2.5 · 250 | 17–180 | rejects `none` |
| Terra (`gpt-6.1-terra`) | "Fast, efficient … clear, natural writing", visual reasoning, computer use | 4 | 1 · 5 | 25 · 1.25 · 125 | 35–285 | `none`…`max`, default `medium` |
| Luna (`gpt-6-luna`) | "Most efficient … focused, high-volume tasks"; extraction, triage | 4 | 0.10 · 0.50 | 2.5 · 0.25 · 12.5 | 350–3,000 | `none`…`max`, default `medium` |

Relative plan weight per token (from the credit rates): Luna 1 : Terra 10 : Sol 20 : Astra 80. The older slugs the account lists (`gpt-6.2-astra`, `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-5.6-luna`) cost the same or more than the newest model in their class, so there is no reason to use them.

## Evidence

**Class positioning.**
- The models index describes Astra as the flagship "for complex reasoning and coding", Sol as the choice "to balance intelligence and cost", Terra as "fast, efficient … clear, natural writing", and Luna as being for "cost-sensitive, high-volume workloads" ([models](https://developers.openai.com/api/docs/models)).
- The model-selection guide says: "For most API workflows, start with GPT-6.2 Sol at medium reasoning effort"; "Use GPT-6 Luna for small, repeatable tasks". For "Adapt existing content" it lists Terra·Medium, Sol·Medium and Sol·High, and adds "Also consider GPT-6.1 Terra · Medium … for concise rewriting" ([model selection](https://developers.openai.com/api/docs/guides/model-selection)).
- The Terra launch post says Terra has "clearer, more natural writing" and finishes tasks ">3× faster than GPT-6 Astra and GPT-6.1 Sol". It also says "the same usage allowance covers … substantially more than with GPT-6.1 Sol or GPT-6 Astra". Its error rate on error-inducing prompts is 16.7% at low effort and 4.3% at max ([Introducing GPT-6.1 Terra](https://openai.com/index/introducing-gpt-6-1-terra/)).
- The Sol/Luna post reports these factuality results: Sol makes "about half as many mistakes" as its predecessor, and Luna "at higher effort levels … matches GPT-5.6 Sol" ([Introducing GPT-6 Sol and Luna](https://openai.com/index/introducing-gpt-6-sol-and-luna/)).
- Newest model in each class (Doc): Astra 6.3 (marked "Latest"), Sol 6.2, Terra 6.1, Luna 6 ([models](https://developers.openai.com/api/docs/models)). On the model pages, the Astra 6.3 and Luna knowledge cutoff is 2026-05-18, and the Sol 6.2 and Terra 6.1 cutoff is 2026-06-01.

**Croatian and multilingual quality.** OpenAI's models index says only that "all latest OpenAI models support … multilingual capabilities" ([models](https://developers.openai.com/api/docs/models)).
- The GPT-6.2, 6.3 Astra and 6.1 Terra system cards contain no multilingual evaluation. They only link to a list of languages ChatGPT supports ([GPT-6.2 card](https://deploymentsafety.openai.com/gpt-6-2-astra-sol), [6.3 Astra card](https://deploymentsafety.openai.com/gpt-6-3-astra), [6.1 Terra card](https://deploymentsafety.openai.com/gpt-6-1-terra)). That list covers interface languages and includes Croatian ([Help Center](https://help.openai.com/en/articles/8357869)).
- I found no published per-class score for Croatian or South Slavic languages, nor for grammatical-error judgement in them. **Not documented.**
- **Inference:** larger models are usually better at mid-resource languages. Drift toward Serbian (ekavian forms like *hleb*/*mleko*, *da li*, *da + present* where Croatian uses the infinitive) and false-positive "corrections" are the risks to measure. That makes the analysis job, not the chat job, the place to spend on Sol.

**Reasoning effort.**
- The reasoning guide recommends `none` for "latency-critical tasks that do not benefit from any reasoning", and `low` for "customer support / chat assistant workflows" with "a modest latency increase". It recommends `medium` "when quality and reliability matter, and the task involves … judgement". It adds that models "reason adaptively … using fewer tokens for simpler tasks" ([reasoning](https://developers.openai.com/api/docs/guides/reasoning)).
- The same guide says Sol 6.2 and Astra 6.2 reject `none`. Astra 6.3 supports `low` through `max`. GPT-6.1 Sol, GPT-6 Sol and Luna default to `medium`.
- Higher effort "takes longer and uses more tokens" ([Codex models](https://developers.openai.com/codex/models)). Reasoning tokens are billed as output tokens.
- **Inference:** `low` rather than `none` for chat. Recasting a mistake and weaving in 3–5 target words is a small planning task.
- "Ultra" and "persistent" are Codex features, not values of `reasoning.effort`. Ultra uses subagents. Persistent is a separate API feature that requires omitting effort ([Codex models](https://developers.openai.com/codex/models), [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra)). Don't send either from the bot.

**Plan usage.**
- "Model choice, context, reasoning, tool use, retrieval, and caching all affect usage" ([Codex pricing](https://developers.openai.com/codex/pricing)). The credit and message tables above come from the same page.
- Fast mode costs 2–2.5× included usage. Don't use it.
- On Plus, shared usage has "both five-hour and weekly limits"; on Pro, "only the weekly limit applies" ([Help Center: Codex with your ChatGPT plan](https://help.openai.com/en/articles/11369540)). The brief's assumption that Pro shares a 5-hour window is wrong.
- Sign in with ChatGPT requests "use your plan's included allowance". In Settings → Usage you can set a **weekly limit per app**, which "is a cap – not a separate pool". The page also says "Usage rates may differ between an app and ChatGPT" ([Help Center: plan in other apps](https://help.openai.com/en/articles/20001542-using-your-chatgpt-plan-in-other-apps-and-sites)).
- **Inference:** app requests are probably metered like Codex credits, but this is not documented. Setting a weekly cap for Razgovor protects the coding budget.
- **Rough size (inference):** assume 20 user messages a day, each causing a reply (~5k input / 0.5k output tokens) and an analysis (~5k / 1.5k). That is about 0.2M input and 0.04M output tokens a day. With the recommended split this costs about 16 credits a day before caching. All-Astra would cost about 80.

**Constraints of the Sign in with ChatGPT path.**
- Requests must set `store: false` and `stream: true`. The path doesn't accept `temperature`, `max_output_tokens`, `prompt_cache_retention`, `background` and similar fields ([preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)).
- `reasoning` and `text.format` are not on the unsupported list. The spike already proved that `text.format` works.
- Use a model listed in `GET /v1/models` for the account ([models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)).
- An unsupported model or service-tier override returns 400 `subscription_sharing_unsupported_capability` ([errors](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery)).

## Open questions

- Does each model accept every effort level on this path? This is not documented; the test below checks it.
- Do Sign in with ChatGPT requests burn plan usage at the Codex credit rates, and does cached input get the 1/20 discount? Not documented. To find out, check Settings → Usage before and after the test.
- How good is each class at judging Croatian grammar? No published data exists, so only the test below can answer it.
- API defaults are `medium` for Terra and Luna. Codex shows `low` as the default for Terra. Neither confirms what the plan path uses when effort is omitted.

## Suggested live test (for the main agent to run later)

1. **Inputs.** Write 8 real-style learner messages, with an answer key checked by a native speaker if possible:
   - wrong case after a preposition (*u Zagreb* for location);
   - wrong aspect;
   - clitic placement;
   - gender agreement;
   - an English word mid-sentence;
   - typing without diacritics (*cesto*);
   - a Serbian-ism (*Da li si…*, *hleb*);
   - one fully correct sentence, to catch false positives.
2. **Chat** (job 1). Run with the same persona, context and target words on `gpt-6.1-terra`·`none`, `gpt-6.1-terra`·`low` and `gpt-6.2-sol`·`low`. Score each reply 1–5 on:
   - standard ijekavian Croatian;
   - naturalness;
   - whether the recast is present;
   - whether the target words are used;
   - Croatian only.

   Record time to first token and total time.
3. **Analysis** (job 2). Run `gpt-6.1-terra`·`medium`, `gpt-6.2-sol`·`medium` and `gpt-6.3-astra`·`low`. For each, measure:
   - recall and precision of mistakes against the key;
   - false positives on the correct sentence;
   - whether the category is right;
   - whether the JSON is valid.
4. **Cost.** For every run, log `response.usage`: input, cached and output tokens, including reasoning tokens. Note the change in Settings → Usage.
5. **Decision rule.** Keep the lightest setting within 1 point of the best on naturalness and with no grammar-judgement errors on the key, as model selection advises: "keep the lightest setting that meets your quality bar".
