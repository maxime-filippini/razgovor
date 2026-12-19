/**
 * Generate the seed deck once with the model: about 300 words and phrases for
 * family life, written to apps/bot/seed/deck.json. Edit that file by hand afterwards;
 * the bot loads new entries from it on startup.
 *
 *   bun tools/gen-deck.ts
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import * as LanguageModel from "effect/ai/LanguageModel";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as PlanModel from "@razgovor/chatgpt/PlanModel";
import { Deck, TOPICS } from "@razgovor/bot/prompts";
import { localAccessToken } from "./credentials.ts";

const GUIDE: Record<(typeof TOPICS)[number], string> = {
  family: "family members and in-laws (svekrva, punac, šogor...), relationships, ages, describing people",
  food: "food, cooking, meals at the family table, compliments to the cook, drinks",
  holidays: "holidays and celebrations (Božić, Uskrs, birthdays, name days, weddings), wishes and toasts",
  home: "the home, rooms, furniture, chores, helping out, the garden",
  small_talk: "small talk: weather, plans, work, travel, polite phrases, agreeing and asking",
  health: "health and wellbeing: feeling ill, tired, the doctor, asking after someone's health",
};

const program = Effect.gen(function* () {
  const token = yield* localAccessToken;
  const words: Array<{ hr: string; en: string; topic: string }> = [];
  for (const topic of TOPICS) {
    const response = yield* LanguageModel.generateObject({
      objectName: "deck",
      schema: Deck,
      prompt: `Write 50 high-frequency Croatian words and short phrases for an A2 learner who wants to talk with their partner's Croatian family. Topic: ${GUIDE[topic]}.
Prefer useful whole phrases ("Dobar tek!" / "Enjoy your meal!", "Kako ste?" / "How are you?") over single words; about half should be phrases. Standard Croatian (ijekavian, as spoken in Zagreb). Nouns in nominative singular, verbs in the infinitive. Every item gets topic "${topic}". No duplicates.`,
    }).pipe(
      Effect.provide(PlanModel.layer()),
      Effect.provideService(PlanModel.AccessToken, { get: Effect.succeed(token) }),
    );
    for (const w of response.value.words) words.push({ hr: w.hr.trim(), en: w.en.trim(), topic });
    console.log(`${topic}: ${response.value.words.length}`);
  }
  const seen = new Set<string>();
  const unique = words.filter((w) => {
    const key = w.hr.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory("seed", { recursive: true });
  yield* fs.writeFileString("apps/bot/seed/deck.json", `${JSON.stringify(unique, null, 1)}\n`);
  console.log(`Wrote ${unique.length} entries to apps/bot/seed/deck.json`);
});

program.pipe(Effect.provide(Layer.mergeAll(BunServices.layer, FetchHttpClient.layer)), BunRuntime.runMain);
