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
