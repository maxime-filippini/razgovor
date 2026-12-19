/**
 * Word states: new -> shaky -> solid.
 *
 * - Each correct use (in chat, a quiz or a lesson exercise) promotes the word
 *   one step and pushes its next review out.
 * - A misuse makes the word shaky and due now, whatever its state was.
 */
export type WordState = "new" | "shaky" | "solid";

export interface WordProgress {
  readonly state: WordState;
  readonly intervalDays: number;
  /** When the word is next due for review (null: never reviewed). */
  readonly dueAt: number | null;
  readonly usedCount: number;
  readonly misusedCount: number;
  readonly lastUsedAt: number | null;
  readonly lastMisusedAt: number | null;
}

export type WordKind = "word" | "phrase";

/** A guess for entries that don't say: several words are a phrase, but a reflexive verb ("bojati se") is a word. */
export const wordKind = (hr: string): WordKind => {
  const parts = hr.trim().split(/\s+/);
  return parts.length === 1 || (parts.length === 2 && parts[1] === "se") ? "word" : "phrase";
};

export const DAY = 24 * 60 * 60 * 1000;
export const MAX_INTERVAL_DAYS = 60;

export const freshProgress: WordProgress = {
  state: "new",
  intervalDays: 0,
  dueAt: null,
  usedCount: 0,
  misusedCount: 0,
  lastUsedAt: null,
  lastMisusedAt: null,
};

const promote = (state: WordState): WordState => (state === "new" ? "shaky" : "solid");

const nextInterval = (progress: WordProgress, next: WordState): number => {
  if (progress.state === "new") return 1;
  if (progress.state === "shaky" && next === "solid") return 4;
  return Math.min(MAX_INTERVAL_DAYS, Math.max(1, progress.intervalDays) * 2);
};

/** Apply one observation of the word. */
export const applyUse = (progress: WordProgress, correct: boolean, now: number): WordProgress => {
  if (correct) {
    const state = promote(progress.state);
    const intervalDays = nextInterval(progress, state);
    return {
      ...progress,
      state,
      intervalDays,
      dueAt: now + intervalDays * DAY,
      usedCount: progress.usedCount + 1,
      lastUsedAt: now,
    };
  }
  return {
    ...progress,
    state: "shaky",
    intervalDays: 1,
    dueAt: now,
    misusedCount: progress.misusedCount + 1,
    lastMisusedAt: now,
  };
};

/** The last thing that happened to the word was a misuse. */
export const isMisused = (p: Pick<WordProgress, "lastMisusedAt" | "lastUsedAt">): boolean =>
  p.lastMisusedAt !== null && (p.lastUsedAt === null || p.lastMisusedAt > p.lastUsedAt);

export const isDue = (p: Pick<WordProgress, "state" | "dueAt">, now: number): boolean =>
  p.state !== "new" && p.dueAt !== null && p.dueAt <= now;
