// Pure scorecard: our own odds line vs the venue's price line over settled windows.
// Answers "are we faster" (who showed the winner first) and "are we better" (who was closer to the result).
// Display and Astra context only: never feeds odds, Model, Study or any order path.
export type EdgePoint = [number, number]; // [seconds into window, UP probability x1000]
export type EdgeWindow = { ours: EdgePoint[]; market: EdgePoint[]; result: "UP" | "DOWN" };
export type OddsEdge = {
  windows: number;
  /** Windows where each line showed the winner (60%+ and held to the close) first. */
  oursFirst: number; marketFirst: number; sameTime: number;
  /** Median seconds our line showed the winner before the venue (negative = venue first). */
  medianLeadSec: number | null;
  /** Mean squared miss vs the real result; lower is better. */
  brierOurs: number | null; brierMarket: number | null;
  /** Windows where a line showed 65%+ on the side that lost. */
  fakeOutsOurs: number; fakeOutsMarket: number;
  /** Windows where the two lines picked opposite sides, and how often ours was right. */
  disagreeWindows: number; disagreeOursRight: number;
};

export const EDGE_MIN_WINDOWS = 20;
const LOCK = 0.6, FAKE = 0.35, MAX_GAP_SEC = 30, MIN_PAIRS = 8;

type Pair = { s: number; o: number; m: number }; // chance each line gave the side that won

/** Both lines are read on the venue's own sample times, so a denser line gets no head start. */
function pairs(w: EdgeWindow): Pair[] {
  const win = (p: number) => (w.result === "UP" ? p / 1000 : 1 - p / 1000);
  const ours = [...w.ours].sort((a, b) => a[0] - b[0]);
  const out: Pair[] = [];
  let i = -1;
  for (const [s, m] of [...w.market].sort((a, b) => a[0] - b[0])) {
    while (i + 1 < ours.length && (ours[i + 1]?.[0] ?? Infinity) <= s) i++;
    const o = ours[i];
    if (o && s - o[0] <= MAX_GAP_SEC) out.push({ s, o: win(o[1]), m: win(m) });
  }
  return out;
}

/** First second from which a line stayed at 60%+ on the winner until the close. */
function lockSec(ps: Pair[], pick: (p: Pair) => number): number | null {
  let at: number | null = null;
  for (const p of ps) at = pick(p) >= LOCK ? (at ?? p.s) : null;
  return at;
}

export function summarizeOddsEdge(windows: EdgeWindow[]): OddsEdge {
  const leads: number[] = [];
  let n = 0, oursFirst = 0, marketFirst = 0, sameTime = 0, sqO = 0, sqM = 0, samples = 0;
  let fakeO = 0, fakeM = 0, disagree = 0, disagreeOurs = 0;
  for (const w of windows) {
    const ps = pairs(w);
    if (ps.length < MIN_PAIRS) continue;
    n++;
    for (const p of ps) { sqO += (1 - p.o) ** 2; sqM += (1 - p.m) ** 2; samples++; }
    if (ps.some((p) => p.o <= FAKE)) fakeO++;
    if (ps.some((p) => p.m <= FAKE)) fakeM++;
    const split = ps.find((p) => (p.o - 0.5) * (p.m - 0.5) < 0 && Math.abs(p.o - 0.5) >= 0.05 && Math.abs(p.m - 0.5) >= 0.05);
    if (split) { disagree++; if (split.o > 0.5) disagreeOurs++; }
    const lo = lockSec(ps, (p) => p.o), lm = lockSec(ps, (p) => p.m);
    if (lo != null && lm != null) {
      leads.push(lm - lo);
      if (lo < lm) oursFirst++; else if (lm < lo) marketFirst++; else sameTime++;
    } else if (lo != null) oursFirst++;
    else if (lm != null) marketFirst++;
  }
  leads.sort((a, b) => a - b);
  const mid = leads.length >> 1;
  const median = leads.length === 0 ? null : leads.length % 2 ? leads[mid] ?? null : ((leads[mid - 1] ?? 0) + (leads[mid] ?? 0)) / 2;
  const r4 = (x: number) => Math.round(x * 10000) / 10000;
  return {
    windows: n, oursFirst, marketFirst, sameTime, medianLeadSec: median,
    brierOurs: samples ? r4(sqO / samples) : null, brierMarket: samples ? r4(sqM / samples) : null,
    fakeOutsOurs: fakeO, fakeOutsMarket: fakeM, disagreeWindows: disagree, disagreeOursRight: disagreeOurs,
  };
}
