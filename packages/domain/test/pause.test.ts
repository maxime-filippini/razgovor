import { describe, expect, it } from "vitest";
import { DEFAULT_PAUSE_MS, isPaused, MAX_PAUSE_MS, mayInitiate, MENU, parseCommand, parseDuration } from "../src/pause.ts";

const now = Date.UTC(2026, 11, 10, 12);

describe("pause rules", () => {
  it("parses durations", () => {
    expect(parseDuration("2d")).toBe(2 * 86_400_000);
    expect(parseDuration("12h")).toBe(12 * 3_600_000);
    expect(parseDuration("30m")).toBe(30 * 60_000);
    expect(parseDuration("1w")).toBe(7 * 86_400_000);
    expect(parseDuration("1.5h")).toBe(1.5 * 3_600_000);
    expect(parseDuration("soon")).toBeUndefined();
    expect(parseDuration("0d")).toBeUndefined();
  });

  it("/pause sets an end time, defaults to a day and caps at 30 days", () => {
    expect(parseCommand("/pause 2d", now)).toEqual({ kind: "pause", until: now + 2 * 86_400_000 });
    expect(parseCommand("/pause", now)).toEqual({ kind: "pause", until: now + DEFAULT_PAUSE_MS });
    expect(parseCommand("/pause 90d", now)).toEqual({ kind: "pause", until: now + MAX_PAUSE_MS });
    expect(parseCommand("/pause@RazgovorBot 3h", now)).toEqual({ kind: "pause", until: now + 3 * 3_600_000 });
    expect(parseCommand("/pause forever", now)).toEqual({ kind: "invalid", command: "/pause" });
  });

  it("/resume, /consent and ordinary text", () => {
    expect(parseCommand("/resume", now)).toEqual({ kind: "resume" });
    expect(parseCommand("/consent", now)).toEqual({ kind: "consent", on: true });
    expect(parseCommand("/consent off", now)).toEqual({ kind: "consent", on: false });
    expect(parseCommand("/level", now)).toEqual({ kind: "level", level: undefined });
    expect(parseCommand("/level b1", now)).toEqual({ kind: "level", level: "B1" });
    expect(parseCommand("/level fluent", now)).toEqual({ kind: "invalid", command: "/level" });
    expect(parseCommand("/save ovakvo vrijeme", now)).toEqual({ kind: "save", phrase: "ovakvo vrijeme" });
    expect(parseCommand("/save „ovakvo vrijeme”!", now)).toEqual({ kind: "save", phrase: "ovakvo vrijeme" });
    expect(parseCommand("/save", now)).toEqual({ kind: "invalid", command: "/save" });
    expect(parseCommand("/ask is vjetra from vjetar?", now)).toEqual({ kind: "ask", question: "is vjetra from vjetar?" });
    expect(parseCommand("/aside why genitive", now)).toEqual({ kind: "ask", question: "why genitive" });
    expect(parseCommand("/aside", now)).toEqual({ kind: "invalid", command: "/ask" });
  });

  it("lists only commands the parser knows, in Telegram's format", () => {
    for (const { command, description } of MENU) {
      expect(command).toMatch(/^[a-z0-9_]{1,32}$/);
      expect(description.length).toBeGreaterThanOrEqual(3);
      expect(description.length).toBeLessThanOrEqual(256);
      expect(parseCommand(`/${command} x`, now)?.kind).not.toBe("unknown");
    }
    expect(parseCommand("/foo", now)).toEqual({ kind: "unknown", command: "/foo" });
    expect(parseCommand("Bok, kako si?", now)).toBeUndefined();
  });

  it("is paused until the end time", () => {
    expect(isPaused(null, now)).toBe(false);
    expect(isPaused(now + 1, now)).toBe(true);
    expect(isPaused(now, now)).toBe(false);
  });

  it("initiates only with consent and outside a pause", () => {
    expect(mayInitiate({ consent: true, pauseUntil: null }, now)).toBe(true);
    expect(mayInitiate({ consent: false, pauseUntil: null }, now)).toBe(false);
    expect(mayInitiate({ consent: true, pauseUntil: now + 1000 }, now)).toBe(false);
    expect(mayInitiate({ consent: true, pauseUntil: now - 1000 }, now)).toBe(true);
  });
});
