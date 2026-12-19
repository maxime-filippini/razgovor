import { describe, expect, it } from "vitest";
import { below, parseLevel } from "../src/level.ts";

describe("level", () => {
  it("parses CEFR levels, case-insensitively", () => {
    expect(parseLevel(" b2 ")).toBe("B2");
    expect(parseLevel("A3")).toBeUndefined();
    expect(parseLevel("")).toBeUndefined();
  });

  it("simplifies one step down, never under A1", () => {
    expect(below("B1")).toBe("A2");
    expect(below("A1")).toBe("A1");
  });
});
