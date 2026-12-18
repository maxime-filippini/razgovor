/** One-line vocab quizzes: pick a due word, grade the answer without the model. */

/** Lowercase, drop punctuation and collapse spaces. Keeps diacritics. */
export const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[.,!?;:"'“”„()…-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Also drop diacritics: č ć -> c, š -> s, ž -> z, đ -> d(j). */
export const fold = (s: string) =>
  normalize(s)
    .replace(/đ/g, "dj")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

const distance = (a: string, b: string): number => {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[b.length]!;
};

export type QuizGrade = "correct" | "close" | "wrong";

/**
 * `correct`: the answer contains the expected word or phrase.
 * `close`: right apart from diacritics or one typo (counts as correct use,
 * but the bot shows the exact spelling).
 */
export const gradeQuiz = (expected: string, answer: string): QuizGrade => {
  const e = normalize(expected);
  const a = normalize(answer);
  if (e.length === 0) return "wrong";
  if (a === e || ` ${a} `.includes(` ${e} `)) return "correct";
  const fe = fold(expected);
  const fa = fold(answer);
  if (fa === fe || ` ${fa} `.includes(` ${fe} `)) return "close";
  if (fe.length >= 5 && distance(fa, fe) <= 1) return "close";
  return "wrong";
};
