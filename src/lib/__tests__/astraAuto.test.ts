import { describe, expect, it } from "vitest";
import { astraDue, resultFromClose, scoreAstra, winRate } from "@/lib/astraAuto";

describe("Astra automatic calls", () => {
  it("calls once the window has data and stops before it is too late", () => {
    expect(astraDue(300, 59)).toBe(false);
    expect(astraDue(300, 60)).toBe(true);
    expect(astraDue(300, 201)).toBe(false);
    expect(astraDue(900, 179)).toBe(false);
    expect(astraDue(900, 180)).toBe(true);
    expect(astraDue(900, 661)).toBe(false);
  });
  it("counts only UP/DOWN calls; WAIT is never right or wrong", () => {
    expect(scoreAstra("UP", "UP")).toBe(true);
    expect(scoreAstra("DOWN", "UP")).toBe(false);
    expect(scoreAstra("WAIT", "UP")).toBeNull();
    expect(scoreAstra("UP", null)).toBeNull();
    expect(winRate(3, 4)).toBe(0.75);
    expect(winRate(0, 0)).toBeNull();
  });
  it("settles a close against the strike per venue rule", () => {
    expect(resultFromClose(300, 100, 100)).toBe("UP");
    expect(resultFromClose(900, 100, 100)).toBe("DOWN");
    expect(resultFromClose(900, 100, 101)).toBe("UP");
    expect(resultFromClose(300, 100, 99)).toBe("DOWN");
  });
});
