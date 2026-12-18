import { describe, expect, it } from "vitest";
import { gradeQuiz } from "../src/domain/quiz.ts";

describe("quiz grading", () => {
  it("accepts the phrase, alone or in a sentence", () => {
    expect(gradeQuiz("Dobar tek!", "dobar tek")).toBe("correct");
    expect(gradeQuiz("svekrva", "To je moja svekrva.")).toBe("correct");
  });
  it("is lenient on diacritics and one typo", () => {
    expect(gradeQuiz("žlica", "zlica")).toBe("close");
    expect(gradeQuiz("kuhinja", "kuhina")).toBe("close");
  });
  it("rejects wrong answers", () => {
    expect(gradeQuiz("vilica", "nož")).toBe("wrong");
    expect(gradeQuiz("svekrva", "")).toBe("wrong");
  });
});
