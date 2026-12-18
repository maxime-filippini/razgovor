import { describe, expect, it } from "vitest";
import { clampToWindow, localParts, planOpeners, zonedTime } from "../src/domain/time.ts";

const TZ = "Europe/Zagreb";

describe("local time and the opener plan", () => {
  it("converts local wall time, across DST", () => {
    expect(zonedTime("2026-12-10", 8, 0, TZ)).toBe(Date.UTC(2026, 11, 10, 7, 0));
    expect(zonedTime("2026-07-10", 8, 0, TZ)).toBe(Date.UTC(2026, 6, 10, 6, 0));
    expect(localParts(Date.UTC(2026, 11, 10, 23, 30), TZ)).toMatchObject({ date: "2026-12-11", hour: 0, minute: 30, weekday: 5 });
  });

  it("plans 3 openers between 08:00 and 21:00, at least 90 minutes apart", () => {
    for (const r of [0, 0.5, 0.999]) {
      const times = planOpeners("2026-12-10", TZ, () => r);
      expect(times).toHaveLength(3);
      for (const at of times) {
        const p = localParts(at, TZ);
        expect(p.date).toBe("2026-12-10");
        expect(p.hour).toBeGreaterThanOrEqual(8);
        expect(p.hour).toBeLessThan(21);
      }
      expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(90 * 60_000);
      expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(90 * 60_000);
    }
  });

  it("clamps follow-ups into the window", () => {
    const night = Date.UTC(2026, 11, 10, 22, 30); // 23:30 local
    expect(clampToWindow(night, TZ)).toBe(zonedTime("2026-12-11", 8, 0, TZ));
    const early = Date.UTC(2026, 11, 10, 5, 0); // 06:00 local
    expect(clampToWindow(early, TZ)).toBe(zonedTime("2026-12-10", 8, 0, TZ));
    const noon = Date.UTC(2026, 11, 10, 11, 0);
    expect(clampToWindow(noon, TZ)).toBe(noon);
  });
});
