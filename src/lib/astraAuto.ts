// Pure rules for Astra's automatic per-window calls. Advisory only: never feeds odds or trading.
export type AstraWindowSec = 300 | 900;
export type AstraSide = "UP" | "DOWN";

/** One call per window, made once enough of the window has printed and while it can still matter. */
export function astraDue(windowSec: AstraWindowSec, elapsedSec: number): boolean {
  return windowSec === 300 ? elapsedSec >= 60 && elapsedSec <= 200 : elapsedSec >= 180 && elapsedSec <= 660;
}

/** WAIT is not a prediction, so it never counts as right or wrong. */
export function scoreAstra(bias: string | null, result: AstraSide | null): boolean | null {
  if (result == null || (bias !== "UP" && bias !== "DOWN")) return null;
  return bias === result;
}

/** Fallback result when the venue's official outcome is missing: 5m counts a tie as UP, 15m needs a close above strike. */
export function resultFromClose(windowSec: AstraWindowSec, strike: number, close: number): AstraSide {
  return (windowSec === 300 ? close >= strike : close > strike) ? "UP" : "DOWN";
}

export function winRate(correct: number, settled: number): number | null {
  return settled > 0 ? correct / settled : null;
}

/**
 * Measured facts about the current lead, so Astra judges "will this lead hold" instead of echoing the price side.
 * normalMoveToCloseUsd = one-minute ATR scaled by the square root of the minutes left.
 */
export function leadFacts(i: { spot: number; strike: number; atr1m: number | null; secondsLeft: number; elapsedSec: number; windowBtc: number | null; btcLast15m: number | null }) {
  const leadUsd = Math.abs(i.spot - i.strike);
  const normal = i.atr1m != null && i.atr1m > 0 ? i.atr1m * Math.sqrt(Math.max(i.secondsLeft, 1) / 60) : null;
  const ratio = normal != null ? leadUsd / normal : null;
  const expected = i.btcLast15m != null ? (i.btcLast15m / 900) * i.elapsedSec : null;
  const thin = i.windowBtc == null ? null : i.windowBtc < 2 || (expected != null && i.windowBtc < 0.3 * expected);
  return {
    priceSide: (i.spot >= i.strike ? "UP" : "DOWN") as AstraSide,
    leadUsd,
    normalMoveToCloseUsd: normal,
    leadVsNormalMove: ratio,
    // ATR overstates a typical close-to-close move, so only a ratio under 0.3 is called tiny.
    leadSize: ratio == null ? null : ratio < 0.3 ? "tiny" as const : ratio < 1 ? "moderate" as const : "strong" as const,
    windowVolumeBtc: i.windowBtc,
    usualVolumeByNowBtc: expected,
    volumeTooThinToTrust: thin,
  };
}

/** Astra against the free yardstick "bet the side the price is on at call time", on the same settled windows. */
export function astraYardstick(rows: { bias: string | null; spot: number | string | null; strike: number | string | null; result: string | null }[]) {
  const y = { settled: 0, priceRight: 0, astraCalls: 0, astraRight: 0, sameAsPrice: 0, neutral: 0, neutralPriceHeld: 0 };
  for (const r of rows) {
    if ((r.result !== "UP" && r.result !== "DOWN") || r.spot == null || r.strike == null || !r.bias) continue;
    const side = Number(r.spot) >= Number(r.strike) ? "UP" : "DOWN";
    y.settled++;
    if (side === r.result) y.priceRight++;
    if (r.bias === "UP" || r.bias === "DOWN") {
      y.astraCalls++;
      if (r.bias === r.result) y.astraRight++;
      if (r.bias === side) y.sameAsPrice++;
    } else {
      y.neutral++;
      if (side === r.result) y.neutralPriceHeld++;
    }
  }
  return y;
}
