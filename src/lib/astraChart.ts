// The Crypto page "BTC 1m · TA v2 · Trendlines" chart, as numbers for Astra.
// Pure: reuses the chart's own helpers (emaSeries, sessionVwap, bollinger, fibLevels, detectSpike).
// Read-only input for Astra; nothing here is read by odds, Model, Study or any order path.
import { bollinger, emaSeries, sessionVwap } from "./ta/taEngine";
import { detectSpike, detectTrendlines } from "./ta/trendlines";
import { fibLevels } from "./ta/fib";
import type { Candle } from "./ta/chartSignals";

const r2 = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);
const hhmm = (t: number) => new Date(t).toISOString().slice(11, 16);
const EMA_PERIODS = [9, 21, 55, 145, 169] as const;
const FIB_MINUTES = [120, 500] as const;

function fib(cs: Candle[], minutes: number, spot: number) {
  const win = cs.slice(-minutes);
  if (win.length < 20) return null;
  let hi = win[0]!, lo = win[0]!;
  for (const c of win) { if (c.h > hi.h) hi = c; if (c.l < lo.l) lo = c; }
  const levels = fibLevels(hi.h, lo.l).map((l) => ({ label: l.label, price: r2(l.price) as number }));
  if (!levels.length) return null;
  const below = levels.filter((l) => l.price <= spot).sort((a, b) => b.price - a.price)[0] ?? null;
  const above = levels.filter((l) => l.price > spot).sort((a, b) => a.price - b.price)[0] ?? null;
  return {
    minutes: win.length, high: r2(hi.h), highAt: hhmm(hi.t), low: r2(lo.l), lowAt: hhmm(lo.t),
    swing: hi.t > lo.t ? "up (low came first)" : "down (high came first)",
    levels, nearestBelowSpot: below, nearestAboveSpot: above,
  };
}

/** Everything drawn on the 1m chart that Astra was not given before. `cs` = 1m candles, oldest first. */
export function chartView(cs: Candle[], spot: number, strike: number, nowMs: number) {
  if (cs.length < 30) return null;
  const closes = cs.map((c) => c.c);
  const lastT = cs[cs.length - 1]!.t;
  const emas = EMA_PERIODS.filter((p) => closes.length >= p + 5).map((p) => {
    const s = emaSeries(closes, p);
    const now = s[s.length - 1]!, ago = s[s.length - 6] ?? now;
    return {
      period: p, price: r2(now), spot: spot >= now ? "above" : "below", spotGapUsd: r2(spot - now),
      strike: strike >= now ? "above" : "below", slopeUsdPerMin: r2((now - ago) / 5),
    };
  });
  const vals = emas.map((e) => e.price as number);
  const stack = emas.length < 3 ? null
    : vals.every((v, i) => i === 0 || v < vals[i - 1]!) ? "bull (fast above slow)"
    : vals.every((v, i) => i === 0 || v > vals[i - 1]!) ? "bear (fast below slow)" : "mixed";
  const vwap = sessionVwap(cs);
  const bb = bollinger(closes, 20, 2);

  // Yellow spike dots: same rule as the chart (candle body >= 2x the 20-bar average and a break of the channel).
  const spikes: { at: string; minutesAgo: number; direction: "up" | "down" | null; bodyTimesAvg: number | null; breakPct: number | null }[] = [];
  for (let i = Math.max(21, cs.length - 60); i < cs.length; i++) {
    const slice = cs.slice(0, i + 1);
    const s = detectSpike(slice, detectTrendlines(slice));
    if (s.detected) spikes.push({ at: hhmm(cs[i]!.t), minutesAgo: Math.round((nowMs - cs[i]!.t) / 60_000), direction: s.direction, bodyTimesAvg: r2(s.bodyRatio), breakPct: r2(s.breakPct) });
  }

  // Longer history without flooding the prompt: the last 60 minutes bar by bar, everything older as 15-minute bars.
  const row = (t: number, o: number, h: number, l: number, c: number, v: number) => [hhmm(t), r2(o), r2(h), r2(l), r2(c), r2(v)];
  const older = cs.slice(0, -60);
  const bars = new Map<number, { t: number; o: number; h: number; l: number; c: number; v: number }>();
  for (const c of older) {
    const k = Math.floor(c.t / 900_000) * 900_000;
    const b = bars.get(k);
    if (!b) bars.set(k, { t: k, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v ?? 0 });
    else { b.h = Math.max(b.h, c.h); b.l = Math.min(b.l, c.l); b.c = c.c; b.v += c.v ?? 0; }
  }
  let hi = cs[0]!, lo = cs[0]!;
  for (const c of cs) { if (c.h > hi.h) hi = c; if (c.l < lo.l) lo = c; }

  return {
    candlesUsed: cs.length, lastCandleAt: hhmm(lastT),
    emaLines: emas, emaStack: stack,
    vwap: vwap == null ? null : { price: r2(vwap), spot: spot >= vwap ? "above" : "below", spotGapUsd: r2(spot - vwap), strike: strike >= vwap ? "above" : "below" },
    bollinger: bb && { upper: r2(bb.upper), middle: r2(bb.mean), lower: r2(bb.lower), widthUsd: r2(bb.upper - bb.lower), spotPositionInBand: r2(bb.pctB), spotToUpperUsd: r2(bb.upper - spot), spotToLowerUsd: r2(spot - bb.lower) },
    fib: FIB_MINUTES.map((m) => fib(cs, m, spot)).filter((f) => f != null),
    spikesLast60m: spikes,
    range: { high: r2(hi.h), highAt: hhmm(hi.t), highMinutesAgo: Math.round((nowMs - hi.t) / 60_000), low: r2(lo.l), lowAt: hhmm(lo.t), lowMinutesAgo: Math.round((nowMs - lo.t) / 60_000), spotPositionInRange: hi.h > lo.l ? r2((spot - lo.l) / (hi.h - lo.l)) : null },
    history: { columns: "UTC time, open, high, low, close, volume", last60m_1mBars: cs.slice(-60).map((c) => row(c.t, c.o, c.h, c.l, c.c, c.v ?? 0)), older_15mBars: [...bars.values()].map((b) => row(b.t, b.o, b.h, b.l, b.c, b.v)) },
  };
}

type KalshiBook = {
  ok: boolean; ticker: string | null; secondsToClose: number | null; yesBid: number | null; yesAsk: number | null;
  volume: number | null; openInterest: number | null; yesVol60s: number | null; noVol60s: number | null; tradeCount60s: number | null;
  yesVolWindow: number | null; noVolWindow: number | null; tradeCountWindow: number | null;
  flowLadder: { m: number; yes: number; no: number; trades: number }[] | null;
  yesCostWindow: number | null; noCostWindow: number | null; yesAvgCents: number | null; noAvgCents: number | null;
  yesPayout: number | null; noPayout: number | null; totalCostWindow: number | null; houseIfYes: number | null; houseIfNo: number | null; houseLean: "YES" | "NO" | null;
};

/** The Kalshi rows under the chart buttons (FLOW 60s, WIN 15m, COST 15m, book lean). YES = UP, NO = DOWN. */
export function kalshiRows(k: KalshiBook | null) {
  if (!k?.ok || !k.ticker) return null;
  const share = (a: number | null, b: number | null) => (a != null && b != null && a + b > 0 ? r2(a / (a + b)) : null);
  return {
    market: k.ticker, secondsToClose: k.secondsToClose, upBidPrice: k.yesBid, upAskPrice: k.yesAsk,
    flow60s: { upContracts: k.yesVol60s, downContracts: k.noVol60s, upShare: share(k.yesVol60s, k.noVol60s), trades: k.tradeCount60s },
    win15m: { upContracts: k.yesVolWindow, downContracts: k.noVolWindow, upShare: share(k.yesVolWindow, k.noVolWindow), trades: k.tradeCountWindow, totalVolume: k.volume, openInterest: k.openInterest },
    cost15m: {
      upAvgCents: k.yesAvgCents, upPaidUsd: k.yesCostWindow, downAvgCents: k.noAvgCents, downPaidUsd: k.noCostWindow,
      poolUsd: k.totalCostWindow, payoutIfUpUsd: k.yesPayout, payoutIfDownUsd: k.noPayout,
      bookProfitIfUpUsd: k.houseIfYes, bookProfitIfDownUsd: k.houseIfNo,
      bookLeans: k.houseLean === "YES" ? "UP" : k.houseLean === "NO" ? "DOWN" : null,
    },
    perMinute: (k.flowLadder ?? []).slice(-15).map((m) => ({ minute: m.m, up: Math.round(m.yes), down: Math.round(m.no), trades: m.trades })),
  };
}
