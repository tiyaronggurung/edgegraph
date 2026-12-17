import { describe, expect, it } from "vitest";
import { chartView, kalshiRows } from "@/lib/astraChart";

const T0 = Date.UTC(2026, 0, 5, 12, 0, 0);
const rising = Array.from({ length: 300 }, (_, i) => {
  const p = 40_000 + i * 2;
  return { t: T0 + i * 60_000, o: p - 1, h: p + 3, l: p - 3, c: p, v: 5 };
});
const NOW = T0 + 300 * 60_000;

describe("Astra's view of the Crypto chart", () => {
  it("gives all five EMA lines and where price sits against each", () => {
    const v = chartView(rising, 40_600, 40_590, NOW)!;
    expect(v.emaLines.map((e) => e.period)).toEqual([9, 21, 55, 145, 169]);
    expect(v.emaLines.every((e) => e.spot === "above" && (e.slopeUsdPerMin ?? 0) > 0)).toBe(true);
    expect(v.emaStack).toBe("bull (fast above slow)");
    expect(v.vwap?.spot).toBe("above");
    expect(v.bollinger!.upper!).toBeGreaterThan(v.bollinger!.lower!);
  });
  it("gives Fib levels from the range high and low, and the levels around price", () => {
    const f = chartView(rising, 40_500, 40_590, NOW)!.fib[0]!;
    expect(f.minutes).toBe(120);
    expect(f.high).toBe(40_601);
    expect(f.low).toBe(40_357);
    expect(f.levels.find((l) => l.label === "50%")!.price).toBe(40_479);
    expect(f.nearestBelowSpot!.price).toBeLessThanOrEqual(40_500);
    expect(f.nearestAboveSpot!.price).toBeGreaterThan(40_500);
  });
  it("keeps the long history: last 60 minutes bar by bar, older as 15-minute bars", () => {
    const v = chartView(rising, 40_600, 40_590, NOW)!;
    expect(v.candlesUsed).toBe(300);
    expect(v.history.last60m_1mBars).toHaveLength(60);
    expect(v.history.older_15mBars).toHaveLength(16);
  });
  it("marks a spike only on a big candle that breaks the channel", () => {
    const flat = Array.from({ length: 120 }, (_, i) => {
      const p = 40_000 + (i % 6 < 3 ? i % 6 : 6 - (i % 6)) * 4;
      return { t: T0 + i * 60_000, o: p - 1, h: p + 2, l: p - 2, c: p, v: 5 };
    });
    expect(chartView(flat, 40_000, 40_000, T0 + 120 * 60_000)!.spikesLast60m).toHaveLength(0);
    const last = flat[119]!;
    const jump = [...flat.slice(0, 119), { ...last, o: last.c, c: last.c + 400, h: last.c + 405 }];
    const s = chartView(jump, last.c + 400, 40_000, T0 + 120 * 60_000)!.spikesLast60m;
    expect(s).toHaveLength(1);
    expect(s[0]!.direction).toBe("up");
  });
  it("reads the Kalshi rows as UP and DOWN, with the side the book leans to", () => {
    const base = { ok: true, ticker: "KXBTC15M-X", secondsToClose: 400, yesBid: 60, yesAsk: 62, volume: 1000, openInterest: 500, tradeCount60s: 9, tradeCountWindow: 90, flowLadder: null, yesCostWindow: 114_678, noCostWindow: 162_600, yesAvgCents: 49.9, noAvgCents: 49.7, yesPayout: 229_817, noPayout: 327_196, totalCostWindow: 277_278, houseIfYes: 47_461, houseIfNo: -49_918 };
    const k = kalshiRows({ ...base, yesVol60s: 300, noVol60s: 100, yesVolWindow: 229_817, noVolWindow: 327_196, houseLean: "YES" })!;
    expect(k.flow60s.upShare).toBe(0.75);
    expect(k.win15m.upShare).toBe(0.41);
    expect(k.cost15m.bookLeans).toBe("UP");
    expect(kalshiRows(null)).toBeNull();
  });
});
