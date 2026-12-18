import { describe, expect, it } from "vitest";
import { selectTargets, type TargetCandidate } from "../src/domain/targets.ts";

const now = Date.UTC(2026, 11, 10, 12);
const H = 3_600_000;

let nextId = 1;
const word = (over: Partial<TargetCandidate> = {}): TargetCandidate => ({
  id: nextId++,
  hr: `w${nextId}`,
  topic: null,
  state: "new",
  dueAt: null,
  lastUsedAt: null,
  lastMisusedAt: null,
  lastTargetedAt: null,
  ...over,
});

describe("target-word selection", () => {
  it("prefers misused, then due, then new words, up to 5", () => {
    const misused = word({ state: "shaky", dueAt: now, lastMisusedAt: now - H });
    const dueShaky = word({ state: "shaky", dueAt: now - 2 * H, lastUsedAt: now - 30 * H });
    const dueSolid = word({ state: "solid", dueAt: now - 10 * H, lastUsedAt: now - 99 * H });
    const notDue = word({ state: "solid", dueAt: now + 10 * H, lastUsedAt: now - H });
    const fresh = [word(), word(), word()];
    const targets = selectTargets([notDue, ...fresh, dueSolid, dueShaky, misused], now);
    expect(targets.map((t) => t.reason)).toEqual(["misused", "due", "due", "new", "new"]);
    expect(targets.map((t) => t.word.id)).toEqual([misused.id, dueShaky.id, dueSolid.id, fresh[0]!.id, fresh[1]!.id]);
  });

  it("caps misused words at two, most recent first", () => {
    const ms = [1, 2, 3].map((h) => word({ state: "shaky", lastMisusedAt: now - h * H }));
    const targets = selectTargets(ms, now, { min: 0 });
    expect(targets.filter((t) => t.reason === "misused").map((t) => t.word.id)).toEqual([ms[0]!.id, ms[1]!.id]);
  });

  it("prefers new words from the current topics", () => {
    const food = word({ topic: "food" });
    const family = word({ topic: "family" });
    const home = word({ topic: "home" });
    const targets = selectTargets([food, family, home], now, { topics: ["family", "home"] });
    expect(targets.map((t) => t.word.id)).toEqual([family.id, home.id, food.id]);
  });

  it("skips recently targeted words unless needed to reach the minimum", () => {
    const recent = [word({ lastTargetedAt: now - H }), word({ lastTargetedAt: now - H })];
    const fresh = [word(), word(), word(), word(), word()];
    const targets = selectTargets([...recent, ...fresh], now);
    expect(targets.every((t) => !recent.some((r) => r.id === t.word.id))).toBe(true);
    expect(targets).toHaveLength(5);

    const onlyRecent = selectTargets([...recent, word()], now);
    expect(onlyRecent).toHaveLength(3);
    expect(onlyRecent.filter((t) => t.reason === "filler")).toHaveLength(2);
  });

  it("returns nothing for an empty deck and never duplicates a word", () => {
    expect(selectTargets([], now)).toEqual([]);
    const w = word({ state: "shaky", dueAt: now - H, lastMisusedAt: now - H });
    const targets = selectTargets([w], now);
    expect(targets).toHaveLength(1);
  });
});
