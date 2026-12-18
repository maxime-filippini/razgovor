/**
 * Target words: 3-5 words per reply that the bot must use naturally or ask
 * about. Priority: words I just misused, then words due for review, then new
 * words (preferring the current topics), so early chats work through the seed
 * deck. Words targeted very recently are skipped unless they are needed to
 * reach the minimum.
 */
import { isDue, isMisused, type WordProgress } from "./words.ts";

export interface TargetCandidate extends Pick<WordProgress, "state" | "dueAt" | "lastUsedAt" | "lastMisusedAt"> {
  readonly id: number;
  readonly hr: string;
  readonly topic: string | null;
  readonly lastTargetedAt: number | null;
}

export type TargetReason = "misused" | "due" | "new" | "filler";

export interface Target<W extends TargetCandidate = TargetCandidate> {
  readonly word: W;
  readonly reason: TargetReason;
}

export interface TargetOptions {
  readonly min?: number;
  readonly max?: number;
  /** At most this many misused words. */
  readonly maxMisused?: number;
  /** Fill with due words up to this many targets before adding new words. */
  readonly dueUpTo?: number;
  /** A word targeted less than this long ago is skipped unless needed. */
  readonly cooldownMs?: number;
  /** Topics to prefer for new words, most relevant first. */
  readonly topics?: ReadonlyArray<string>;
}

export const selectTargets = <W extends TargetCandidate>(
  words: ReadonlyArray<W>,
  now: number,
  options: TargetOptions = {},
): Array<Target<W>> => {
  const min = options.min ?? 3;
  const max = options.max ?? 5;
  const maxMisused = options.maxMisused ?? 2;
  const dueUpTo = options.dueUpTo ?? 4;
  const cooldownMs = options.cooldownMs ?? 2 * 60 * 60 * 1000;
  const topics = options.topics ?? [];

  const picked: Array<Target<W>> = [];
  const taken = new Set<number>();
  const cooling = (w: W) => w.lastTargetedAt !== null && now - w.lastTargetedAt < cooldownMs;
  const take = (w: W, reason: TargetReason) => {
    if (picked.length >= max || taken.has(w.id)) return;
    taken.add(w.id);
    picked.push({ word: w, reason });
  };

  // 1. Misused words: most recent misuse first. No cooldown: they need practice now.
  words
    .filter(isMisused)
    .sort((a, b) => (b.lastMisusedAt ?? 0) - (a.lastMisusedAt ?? 0))
    .slice(0, maxMisused)
    .forEach((w) => take(w, "misused"));

  // 2. Due words: shaky before solid, most overdue first.
  const stateRank = (w: W) => (w.state === "shaky" ? 0 : 1);
  const due = words
    .filter((w) => isDue(w, now) && !taken.has(w.id) && !cooling(w))
    .sort((a, b) => stateRank(a) - stateRank(b) || (a.dueAt ?? 0) - (b.dueAt ?? 0) || a.id - b.id);
  for (const w of due) {
    if (picked.length >= dueUpTo) break;
    take(w, "due");
  }

  // 3. New words, preferring the given topics, then deck order.
  const topicRank = (w: W) => {
    const i = w.topic === null ? -1 : topics.indexOf(w.topic);
    return i === -1 ? topics.length : i;
  };
  words
    .filter((w) => w.state === "new" && !taken.has(w.id) && !cooling(w))
    .sort((a, b) => topicRank(a) - topicRank(b) || a.id - b.id)
    .forEach((w) => take(w, "new"));

  // 4. Still short: anything left, least recently targeted first.
  if (picked.length < min) {
    words
      .filter((w) => !taken.has(w.id))
      .sort((a, b) => (a.lastTargetedAt ?? 0) - (b.lastTargetedAt ?? 0) || a.id - b.id)
      .slice(0, min - picked.length)
      .forEach((w) => take(w, "filler"));
  }

  return picked;
};
