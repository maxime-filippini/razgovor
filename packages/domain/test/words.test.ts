import { describe, expect, it } from "vitest";
import { applyUse, DAY, freshProgress, isDue, isMisused, MAX_INTERVAL_DAYS, wordKind, type WordProgress } from "../src/words.ts";

const t0 = Date.UTC(2026, 11, 1, 12);

describe("word state transitions", () => {
  it("promotes one step per correct use: new -> shaky -> solid", () => {
    const a = applyUse(freshProgress, true, t0);
    expect(a.state).toBe("shaky");
    expect(a.intervalDays).toBe(1);
    expect(a.dueAt).toBe(t0 + DAY);
    const b = applyUse(a, true, t0 + DAY);
    expect(b.state).toBe("solid");
    expect(b.intervalDays).toBe(4);
    const c = applyUse(b, true, t0 + 5 * DAY);
    expect(c.state).toBe("solid");
    expect(c.intervalDays).toBe(8);
    expect(c.usedCount).toBe(3);
  });

  it("caps the review interval", () => {
    let p: WordProgress = { ...freshProgress, state: "solid", intervalDays: 50 };
    p = applyUse(p, true, t0);
    expect(p.intervalDays).toBe(MAX_INTERVAL_DAYS);
  });

  it("a misuse makes any word shaky and due now", () => {
    const solid = { ...freshProgress, state: "solid" as const, intervalDays: 16, dueAt: t0 + 16 * DAY, lastUsedAt: t0 - DAY };
    const m = applyUse(solid, false, t0);
    expect(m.state).toBe("shaky");
    expect(m.intervalDays).toBe(1);
    expect(m.dueAt).toBe(t0);
    expect(m.misusedCount).toBe(1);
    expect(isMisused(m)).toBe(true);
    expect(applyUse(freshProgress, false, t0).state).toBe("shaky");
  });

  it("a correct use after a misuse clears the misused flag", () => {
    const m = applyUse(freshProgress, false, t0);
    const ok = applyUse(m, true, t0 + 1000);
    expect(isMisused(ok)).toBe(false);
    expect(ok.state).toBe("solid");
  });

  it("new words are never due; reviewed words are due at dueAt", () => {
    expect(isDue(freshProgress, t0)).toBe(false);
    const a = applyUse(freshProgress, true, t0);
    expect(isDue(a, t0 + DAY - 1)).toBe(false);
    expect(isDue(a, t0 + DAY)).toBe(true);
  });
});

describe("wordKind", () => {
  it("treats several words as a phrase, but a reflexive verb as a word", () => {
    expect(wordKind("kuća")).toBe("word");
    expect(wordKind("bojati se")).toBe("word");
    expect(wordKind("nema veze")).toBe("phrase");
    expect(wordKind(" Dobar tek! ")).toBe("phrase");
    expect(wordKind("ne brini se")).toBe("phrase");
  });
});
