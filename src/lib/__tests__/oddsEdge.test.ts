import { describe, expect, it } from "vitest";
import { summarizeOddsEdge, type EdgePoint } from "@/lib/oddsEdge";

const line = (vals: number[]): EdgePoint[] => vals.map((v, i) => [(i + 1) * 10, v]);

describe("our odds vs the venue", () => {
  it("credits the line that showed the winner first and was closer to the result", () => {
    const e = summarizeOddsEdge([{
      result: "UP",
      ours: line([500, 550, 700, 750, 800, 850, 900, 950]),
      market: line([500, 500, 520, 540, 560, 700, 800, 900]),
    }]);
    expect(e.windows).toBe(1);
    expect(e.oursFirst).toBe(1);
    expect(e.marketFirst).toBe(0);
    expect(e.medianLeadSec).toBe(30); // ours held 60%+ from 30s, the venue from 60s
    expect(e.brierOurs!).toBeLessThan(e.brierMarket!);
  });

  it("does not count a lead that failed to hold, and counts it as a fake-out", () => {
    const e = summarizeOddsEdge([{
      result: "DOWN", // values are UP odds: ours jumped to 70% UP (wrong) before coming back
      ours: line([500, 700, 700, 450, 400, 300, 200, 100]),
      market: line([500, 480, 450, 380, 350, 300, 200, 100]),
    }]);
    expect(e.fakeOutsOurs).toBe(1);
    expect(e.fakeOutsMarket).toBe(0);
    expect(e.marketFirst).toBe(1);
    expect(e.medianLeadSec).toBe(-10);
    expect(e.disagreeWindows).toBe(1);
    expect(e.disagreeOursRight).toBe(0);
  });

  it("skips windows without both lines", () => {
    expect(summarizeOddsEdge([{ result: "UP", ours: line([600, 700]), market: [] }]).windows).toBe(0);
  });
});
