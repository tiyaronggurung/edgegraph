import { describe, expect, it } from "vitest";
import { astraDue, astraYardstick, leadFacts, resultFromClose, scoreAstra, winRate } from "@/lib/astraAuto";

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
  it("sizes the lead against a normal move to the close, and volume too thin to trust", () => {
    const small = leadFacts({ spot: 42974, strike: 42891, atr1m: 86, secondsLeft: 225, elapsedSec: 75, windowBtc: 0.59, btcLast15m: 300 });
    expect(small.priceSide).toBe("UP");
    expect(small.leadSize).toBe("moderate");
    expect(leadFacts({ spot: 42900, strike: 42891, atr1m: 86, secondsLeft: 225, elapsedSec: 75, windowBtc: 40, btcLast15m: 300 }).leadSize).toBe("tiny");
    expect(small.volumeTooThinToTrust).toBe(true);
    const big = leadFacts({ spot: 43400, strike: 42891, atr1m: 86, secondsLeft: 60, elapsedSec: 240, windowBtc: 90, btcLast15m: 300 });
    expect(big.leadSize).toBe("strong");
    expect(big.volumeTooThinToTrust).toBe(false);
    expect(leadFacts({ spot: 100, strike: 101, atr1m: null, secondsLeft: 60, elapsedSec: 60, windowBtc: null, btcLast15m: null }).priceSide).toBe("DOWN");
  });
  it("scores Astra against simply betting the price side, and counts neutral windows apart", () => {
    const y = astraYardstick([
      { bias: "UP", spot: 101, strike: 100, result: "UP" },
      { bias: "UP", spot: 101, strike: 100, result: "DOWN" },
      { bias: "DOWN", spot: 101, strike: 100, result: "DOWN" },
      { bias: "WAIT", spot: 99, strike: 100, result: "UP" },
      { bias: "UP", spot: 101, strike: 100, result: null },
    ]);
    expect(y).toEqual({ settled: 4, priceRight: 1, astraCalls: 3, astraRight: 2, sameAsPrice: 2, neutral: 1, neutralPriceHeld: 0 });
  });
});
