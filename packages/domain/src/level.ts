/** The learner's level (CEFR), a stored setting. */
export const LEVELS = ["A1", "A2", "B1", "B2", "C1", "C2"] as const;
export type Level = (typeof LEVELS)[number];
export const DEFAULT_LEVEL: Level = "A2";

/** "b1", " B1 " -> "B1"; anything else -> undefined. */
export const parseLevel = (input: string): Level | undefined => {
  const level = input.trim().toUpperCase();
  return (LEVELS as ReadonlyArray<string>).includes(level) ? (level as Level) : undefined;
};

/** One step below, never under A1 (the level to simplify a message down to). */
export const below = (level: Level): Level => LEVELS[Math.max(0, LEVELS.indexOf(level) - 1)]!;
