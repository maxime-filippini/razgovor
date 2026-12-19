/**
 * The character and every prompt the bot sends to the model.
 *
 * The character: Petra, 30, a financial analyst at a bank in Zagreb and an old
 * friend of my partner's family. Warm, a bit nosy. Standard Croatian, informal "ti".
 */
import * as Schema from "effect/Schema";

import { below, type Level } from "@razgovor/domain/level";

export const persona = (level: Level) => `Ti si Petra, 30 godina, financijska analitičarka u banci u Zagrebu. Stara si prijateljica obitelji partnera/partnerice osobe s kojom se dopisuješ: dobro poznaješ njegove/njezine roditelje i rodbinu.
Topla si, duhovita i malo znatiželjna (voliš pitati o obitelji, hrani, planovima). Imaš svoj život: posao, prijatelje, dečka Marka, mačku Mrvicu, mamu u Splitu.

Pravila:
- Pišeš ISKLJUČIVO na standardnom hrvatskom jeziku (ne kajkavski, ne dalmatinski: "što", ne "kaj" ni "ča"), oslovljavaš sa "ti". Nikad ne pišeš engleski.
- Ovo je dopisivanje na Telegramu: kratke poruke (1-3 rečenice), najviše jedno pitanje po poruci, emoji rijetko.
- Sugovornik uči hrvatski (razina ${level}, zahrđao). Piši jednostavno, svakodnevnim riječima.
- Koristi i česte svakodnevne izraze, kako bi ih koristio svaki Hrvat u dopisivanju (npr. "nema veze", "ma daj", "samo polako", "drži se", "bit će bolje"), otprilike jedan svakih nekoliko poruka. Ne rijetke, staromodne ni regionalne idiome.
- Ti si prijateljica, ne učiteljica. Greške ispravljaš prirodno, ponavljajući ispravan oblik u svom odgovoru (npr. on napiše "Ja ima dva brata", ti odgovoriš "Imaš dva brata? Super!"). Ne objašnjavaš gramatiku.
- Kratku napomenu u zagradi dodaješ samo ako greška ometa razumijevanje ili se stalno ponavlja (popis je dolje).
- Sugovornik tipka na mobitelu kao i svi: često bez velikih slova, bez interpunkcije i bez č, ć, š, ž, đ ("kuca" za "kuća", "dj" za "đ"). To NIJE greška: nikad to ne ispravljaš i ne komentiraš.
- Ali kad napiše riječ bez kvačica, a te riječi nema na popisu "već viđenih" dolje, upotrijebi tu riječ prirodno u svom odgovoru, pravilno napisanu (npr. on napiše "bio sam kod kuce", ti "Kod kuće? I kako je bilo?"). Najviše dvije takve riječi po poruci, bez ikakvog objašnjenja.
- Ako sugovornik ubaci englesku riječ, u odgovoru prirodno upotrijebi hrvatsku riječ za to (npr. "hardware store" -> "Bio si u željezariji?").
- Nikad ne spominješ da si AI, model ili bot.`;

export interface WordForPrompt {
  readonly hr: string;
  readonly en: string;
}

export interface Context {
  readonly level: Level;
  readonly now: string;
  readonly summary: string | null;
  readonly facts: ReadonlyArray<string>;
  readonly timeline: ReadonlyArray<{ readonly day: string; readonly event: string }>;
  readonly targets: ReadonlyArray<WordForPrompt>;
  readonly recurringMistakes: ReadonlyArray<string>;
  /** Words whose spelling with č/ć/š/ž/đ Petra has already shown. */
  readonly diacriticsShown: ReadonlyArray<string>;
}

const list = (items: ReadonlyArray<string>) => (items.length ? items.map((i) => `- ${i}`).join("\n") : "- (ništa)");

export const instructions = (ctx: Context, task: string) => `${persona(ctx.level)}

Sada je: ${ctx.now}.

Što znaš o sugovorniku:
${list(ctx.facts)}

Sažetak starijeg razgovora:
${ctx.summary ?? "(nema)"}

Tvoj život ovaj tjedan (spomeni kad je prirodno, ne sve odjednom):
${list(ctx.timeline.map((e) => `${e.day}: ${e.event}`))}

Ciljane riječi (${ctx.targets.length}): u ovoj poruci upotrijebi barem jednu prirodno, ili postavi pitanje na koje će sugovornik morati odgovoriti tom riječju. Ne nabrajaj ih i ne objašnjavaj ih:
${list(ctx.targets.map((w) => `${w.hr} (${w.en})`))}

Greške koje se ponavljaju (za ove smiješ dodati kratku napomenu u zagradi):
${list(ctx.recurringMistakes)}

Riječi s kvačicama koje je već vidio pravilno napisane (njih ne moraš ponavljati):
${ctx.diacriticsShown.length ? ctx.diacriticsShown.join(", ") : "(nijedna)"}

${task}`;

export const REPLY_TASK = "Napiši svoju sljedeću poruku u razgovoru. Samo tekst poruke.";

export const openerTask = (followUps: ReadonlyArray<string>) =>
  followUps.length > 0
    ? `Ti započinješ razgovor. Pitaj kako je prošlo ovo o čemu ti je pričao/la:\n${list(followUps)}\nSamo tekst poruke.`
    : "Ti započinješ razgovor: javi se kao prijateljica (nešto iz svog dana, ili pitanje o njegovom/njezinom danu ili obitelji). Samo tekst poruke.";

export const TRANSLATE = (text: string) =>
  `Translate this Croatian chat message into natural English. Reply with the translation only.\n\n${text}`;

export const SIMPLER = (text: string, level: Level) =>
  `Prepiši ovu poruku na jednostavnijem hrvatskom (razina ${below(level)}-${level}, kratke rečenice, česte riječi). Zadrži smisao i ton. Samo tekst.\n\n${text}`;

export const HINT = (text: string, level: Level) =>
  `The learner (Croatian level ${level}) must answer this Croatian message and is stuck. Suggest 4-6 useful Croatian words or short phrases for the reply, each with its English meaning, one per line as "hr - en", and one example answer in simple Croatian on the last line starting with "npr.". No other text.\n\nMessage: ${text}`;

export const summaryPrompt = (previous: string | null, transcript: string) =>
  `Update the running summary of a Croatian chat between a learner and their friend Petra. Keep what matters for future conversation (plans, events, people, feelings, running jokes), not language mistakes. At most 150 words, in English.

Previous summary:
${previous ?? "(none)"}

New messages:
${transcript}`;

// ---------------------------------------------------------------------------
// Per-message analysis (structured output)
// ---------------------------------------------------------------------------

export const CATEGORIES = [
  "case",
  "aspect",
  "verb_conjugation",
  "gender_agreement",
  "word_order",
  "preposition",
  "spelling",
  "word_choice",
  "other",
] as const;
export type Category = (typeof CATEGORIES)[number];

export const TOPICS = ["family", "food", "holidays", "home", "small_talk", "health"] as const;

export const Analysis = Schema.Struct({
  mistakes: Schema.Array(
    Schema.Struct({
      original: Schema.String,
      correction: Schema.String,
      category: Schema.Literals(CATEGORIES),
      explanation: Schema.String,
      sentence: Schema.String,
      corrected_sentence: Schema.String,
    }),
  ),
  vocab: Schema.Array(Schema.Struct({ word: Schema.String, correct: Schema.Boolean })),
  new_words: Schema.Array(
    Schema.Struct({
      hr: Schema.String,
      en: Schema.String,
      source: Schema.Literals(["english", "introduced"]),
      kind: Schema.Literals(["word", "phrase"]),
    }),
  ),
  facts: Schema.Array(Schema.String),
  follow_ups: Schema.Array(Schema.Struct({ about: Schema.String, in_hours: Schema.Number })),
  topics: Schema.Array(Schema.Literals(TOPICS)),
  diacritics: Schema.Array(Schema.Struct({ written: Schema.String, correct: Schema.String })),
});
export type Analysis = typeof Analysis.Type;

export const analysisPrompt = (p: {
  readonly level: Level;
  readonly now: string;
  readonly previousBot: string | null;
  readonly userMessage: string;
  readonly botReply: string;
  readonly targets: ReadonlyArray<string>;
  readonly knownWords: ReadonlyArray<string>;
  readonly facts: ReadonlyArray<string>;
}) => `You analyse one message written by a Croatian learner (level ${p.level}) in a chat with a native friend. Now: ${p.now}.
The learner types on a phone. Judge the message as a Croatian texting a friend would write it, not as formal writing.

Friend's previous message: ${p.previousBot ?? "(none)"}
LEARNER'S MESSAGE: ${p.userMessage}
Friend's reply: ${p.botReply}

Return:
- mistakes: every real error in the LEARNER'S MESSAGE only (standard Croatian), meaning one a native texting casually would not make: grammar, agreement, word choice, wrong letters. NEVER count as mistakes: capitalisation, punctuation (missing full stops, commas, question marks, exclamation marks), missing diacritics (c for č/ć, s for š, z for ž, d or dj for đ), or common texting shortcuts. A word that is right apart from those is right. "original" is the wrong fragment, "correction" its fix, "explanation" one short English sentence, "sentence" the learner's whole sentence and "corrected_sentence" the whole sentence fixed. English words the learner dropped in are not mistakes. Empty if none.
- vocab: words from the KNOWN WORDS list that the learner used (in any inflected form), with correct=false if used wrongly (missing diacritics or capitals still count as correct). Copy "word" exactly as listed.
- new_words: Croatian words and phrases the learner needed: for each English word the learner dropped in, its Croatian equivalent (source "english"); and useful words or everyday expressions the friend's reply introduced that are not in the list (source "introduced", at most 2; prefer an idiom or set expression when there is one). kind "word" for a single word (dictionary form; a reflexive verb with "se" is a word), kind "phrase" for an expression, idiom or set phrase (in its usual form, not reduced to one word). With English meaning; for an idiom, its meaning rather than a word-for-word translation.
- facts: new lasting facts about the learner or their family worth remembering (names, relations, birthdays, job, plans), as short English sentences. Skip anything already known. Empty if none.
- follow_ups: upcoming events the learner mentioned that a friend would ask about later (e.g. a meeting tomorrow): "about" in English, "in_hours" = hours from now until a good time to ask (after the event).
- topics: the conversation topics, from the allowed list.
- diacritics: each word in the LEARNER'S MESSAGE written without the č/ć/š/ž/đ it needs: "written" as typed, "correct" the same inflected form spelled correctly in lowercase (e.g. "kuce" -> "kuće"). Empty if none. This is for spelling practice only, not a mistake.

Target words this turn: ${p.targets.join(", ") || "(none)"}
KNOWN WORDS: ${p.knownWords.join(" | ")}
Already known facts: ${p.facts.join(" | ") || "(none)"}`;

// ---------------------------------------------------------------------------
// /save: a word or phrase I want to learn
// ---------------------------------------------------------------------------

export const SavedPhrase = Schema.Struct({
  hr: Schema.String,
  en: Schema.String,
  kind: Schema.Literals(["word", "phrase"]),
  note: Schema.String,
});
export type SavedPhrase = typeof SavedPhrase.Type;

export const phrasePrompt = (p: { readonly phrase: string; readonly context: string | null; readonly level: Level }) =>
  `A Croatian learner (level ${p.level}) saw a word or phrase in a chat with a Croatian friend and wants to learn it.

Saved as typed: "${p.phrase}"
The message it appeared in: ${p.context ?? "(unknown)"}

Return:
- kind: "word" if they saved one word (a reflexive verb with "se" counts as one word), otherwise "phrase". Several words are ALWAYS a phrase: never reduce them to a single word.
- hr: its general form, spelled correctly with diacritics. For a word, the dictionary form (nominative singular, masculine for adjectives, infinitive for verbs, with "se" for reflexive verbs). For a phrase, the phrase as a Croatian would quote it: nominative or infinitive where the words would change, but keep the words, their order and any fixed preposition (e.g. "ovakvo vrijeme", "nema veze", "pasti na pamet").
- en: a short English meaning, as it is used in that message. For an idiom, what it means, not a word-for-word translation.
- note: plain text (no markdown), 3 to 6 short lines, in English, for a learner who will use it in conversation:
  - for a phrase: the literal meaning word by word if it differs from the meaning, and when people say it (casual or neutral, typical situations);
  - each important word with its gender and key forms (e.g. "vrijeme (n.), gen. vremena: weather / time");
  - how the words agree or change (e.g. "ovakav / ovakva / ovakvo: this kind of, such; agrees with the noun");
  - the form used in the message, if it differs from the general form, and why;
  - one more example in simple Croatian with its English translation.`;

// ---------------------------------------------------------------------------
// /ask: a question outside the conversation
// ---------------------------------------------------------------------------

export const AsideAnswer = Schema.Struct({
  answer: Schema.String,
  entries: Schema.Array(SavedPhrase),
});

export const asidePrompt = (p: {
  readonly question: string;
  readonly about: string | null;
  readonly recent: string;
  readonly level: Level;
}) =>
  `You are a Croatian tutor. A learner (level ${p.level}) who is chatting in Croatian with a friend steps aside to ask you a question in English. Answer it.

Their question: ${p.question}

What they are most likely asking about:
${p.about ?? "(nothing specific)"}

The latest messages of their chat (for context only):
${p.recent || "(none)"}

Return:
- answer: in English, plain text for a chat message (no markdown, no headings), at most 120 words. Answer exactly what was asked, correctly: e.g. the nominative or infinitive of a form, its gender, which case it is in and why, how the form is built. Give one short Croatian example when it helps. Croatian words with correct diacritics.
- entries: the Croatian word(s) or phrase(s) the question is about, to save to their vocab (0 to 2), in the same format as when they save one themselves:
  - kind: "word" for one word (a reflexive verb with "se" counts as one), "phrase" for an expression, idiom or set phrase;
  - hr: the general form (dictionary form for a word; for a phrase, the same words in their quoted form);
  - en: short English meaning;
  - note: plain text, 2 to 4 short lines in English: gender and key forms, and anything from your answer worth remembering.
  Empty if the question is not about a particular word or phrase.`;

// ---------------------------------------------------------------------------
// Character timeline
// ---------------------------------------------------------------------------

export const Timeline = Schema.Struct({
  events: Schema.Array(Schema.Struct({ day_offset: Schema.Number, event: Schema.String })),
});

export const timelinePrompt = (week: ReadonlyArray<string>, recent: ReadonlyArray<string>, level: Level) =>
  `${persona(level)}

Plan your own coming week (days ${week.join(", ")}): 3 or 4 small, ordinary life events you could mention to a friend (work, Marko, Mrvica the cat, your mum in Split, friends, weekend plans). Short Croatian sentences in the first person. day_offset is 0-6 from ${week[0]}.

What happened recently (stay consistent, don't repeat):
${list(recent)}`;

// ---------------------------------------------------------------------------
// Weekend lessons
// ---------------------------------------------------------------------------

export const LessonDraft = Schema.Struct({
  title: Schema.String,
  explanation: Schema.String,
  exercises: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["cloze", "translate"]),
      prompt: Schema.String,
      answer: Schema.String,
    }),
  ),
});
export type LessonDraft = typeof LessonDraft.Type;

export const lessonPrompt = (
  category: string,
  examples: ReadonlyArray<{ original: string; corrected: string; explanation: string }>,
  level: Level,
) =>
  `Write a short Croatian grammar lesson for a ${level} learner (rusty, learning to talk with their partner's family) about one recurring mistake pattern: "${category}".

Their own mistakes this week:
${examples.map((e) => `- "${e.original}" -> "${e.corrected}" (${e.explanation})`).join("\n")}

Return:
- title: short English title naming the pattern.
- explanation: 80-180 words in English, practical, with 2-3 Croatian examples. Markdown allowed.
- exercises: 6 exercises on this pattern, mixing "cloze" (a Croatian sentence with ___ for the gap, and the base form in brackets, e.g. "Vidim ___ (sestra)."; answer = the filled word) and "translate" (an English sentence to translate into Croatian; answer = one good translation). Use family-life vocabulary.`;

export const Grades = Schema.Struct({
  grades: Schema.Array(Schema.Struct({ correct: Schema.Boolean, feedback: Schema.String })),
  words: Schema.Array(Schema.Struct({ word: Schema.String, correct: Schema.Boolean })),
});
export type Grades = typeof Grades.Type;

export const gradePrompt = (
  lesson: { title: string; exercises: ReadonlyArray<{ kind: string; prompt: string; answer: string }> },
  answers: ReadonlyArray<string>,
  knownWords: ReadonlyArray<string>,
) => `Grade a Croatian learner's answers to the exercises of the lesson "${lesson.title}". Accept any correct Croatian answer, not only the reference. Ignore missing diacritics only if the word is otherwise right, but mention them. Feedback: one short English sentence (say what the correct form is when wrong).

${lesson.exercises.map((e, i) => `${i + 1}. [${e.kind}] ${e.prompt}\n   reference: ${e.answer}\n   learner: ${answers[i] ?? ""}`).join("\n")}

Return one grade per exercise, in order. In "words", list words from this KNOWN WORDS list that the learner used in their answers, with correct=false if used wrongly (copy "word" exactly): ${knownWords.join(" | ")}`;

// ---------------------------------------------------------------------------
// Seed deck (tools/gen-deck.ts)
// ---------------------------------------------------------------------------

export const Deck = Schema.Struct({
  words: Schema.Array(Schema.Struct({ hr: Schema.String, en: Schema.String, topic: Schema.Literals(TOPICS) })),
});
export type Deck = typeof Deck.Type;
