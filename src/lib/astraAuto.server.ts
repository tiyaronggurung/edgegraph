// Astra's automatic per-window BTC calls (5m + 15m). Runs on its own cron, behind astra_settings.auto_enabled.
// Reads the same candles, TA v2, trendlines and taker volume the Crypto page shows; writes only astra_* tables.
// Advisory only: nothing here is read by odds, Model, Study or any order path.
import { ASTRA_MODEL, astraVerdictSchema, type AstraVerdict } from "./astraBtc";
import { astraDue, leadFacts, resultFromClose, scoreAstra, type AstraSide, type AstraWindowSec } from "./astraAuto";
import { computeTaScore } from "./ta/taEngine";
import { detectTrendlines } from "./ta/trendlines";
import type { Candle as TCandle } from "./ta/chartSignals";
import { loadBtcSpotVolume, type SpotVolumeLeg } from "./btcSpotVolume.functions";
import { EDGE_MIN_WINDOWS } from "./oddsEdge";
import { loadOddsEdge } from "./oddsEdge.server";
import { computeStrikeOdds, type Tick } from "@/hooks/useStrikeOdds";
import { loadBtcFlowLeanLive } from "./btcFlowLeanHistory.functions";
import { computeFlowLean, flowLeanWinRate } from "./btcFlowLean.functions";
import { loadCompositeDayTotals } from "./compositeDayTotals.functions";
import { chartView, kalshiRows } from "./astraChart";
import { fetchCoinbaseLive } from "./btcCandles.functions";
import { loadKalshiImpliedSpot } from "./kalshiImpliedSpot.functions";

const r2 = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);
const r4 = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10000) / 10000);
const iso = (ms: number) => new Date(ms).toISOString();

async function candles(sb: any, tf: "1m" | "5m", limit: number): Promise<TCandle[]> {
  const { data } = await sb.from("btc_candles").select("bucket_start,o,h,l,c,v").eq("tf", tf)
    .order("bucket_start", { ascending: false }).limit(limit);
  const saved: TCandle[] = ((data ?? []) as any[]).map((r) => ({
    t: Date.parse(r.bucket_start), o: Number(r.o), h: Number(r.h), l: Number(r.l), c: Number(r.c),
    v: r.v == null ? 0 : Number(r.v),
  })).sort((a, b) => a.t - b.t);
  // Same freshness rule as the Crypto chart: when the saved candles are behind, top up from Coinbase so Astra never reads a stale chart.
  const newest = saved[saved.length - 1]?.t ?? 0;
  if (saved.length >= 5 && Date.now() - newest <= (tf === "1m" ? 120_000 : 600_000)) return saved;
  try {
    const live = await fetchCoinbaseLive(tf, limit);
    const byT = new Map<number, TCandle>();
    for (const c of saved) byT.set(c.t, c);
    for (const c of live) byT.set(c.t, { ...c, v: c.v ?? 0 });
    return [...byT.values()].sort((a, b) => a.t - b.t).slice(-limit);
  } catch { return saved; }
}

function lines(cs: TCandle[]) {
  const t = detectTrendlines(cs);
  return {
    resistanceNow: r2(t.upperAtNow), supportNow: r2(t.lowerAtNow),
    midNow: t.upperAtNow != null && t.lowerAtNow != null ? r2((t.upperAtNow + t.lowerAtNow) / 2) : null,
    distToResistancePct: r4(t.distToUpperPct), distToSupportPct: r4(t.distToLowerPct),
    channelWidthPct: r4(t.channelWidthPct),
    resistanceSlopeUsdPerMin: t.upper ? r2(t.upper.slope * 60_000) : null,
    supportSlopeUsdPerMin: t.lower ? r2(t.lower.slope * 60_000) : null,
    wedge: t.isWedge ? t.wedgeBias : null,
  };
}

const leg = (l: SpotVolumeLeg | null | undefined) => l ? {
  buyBtc: r2(l.buy), sellBtc: r2(l.sell), imbalance: r4(l.imbalance), avgBuyPrice: r2(l.avgBuyPrice), avgSellPrice: r2(l.avgSellPrice),
} : null;

type Chart = { all1m: TCandle[]; kalshi: Awaited<ReturnType<typeof loadKalshiImpliedSpot>> | null; call: { side: string | null; confidencePct: number | null; ageSec: number } | null };
type Desk = { tape: Tick[]; live: Awaited<ReturnType<typeof loadBtcFlowLeanLive>> | null; comp: any | null; day: Awaited<ReturnType<typeof loadCompositeDayTotals>> | null };

/** Same tape read the odds recorder uses (Coinbase ticks preferred), last 10 minutes. */
async function loadTape(sb: any, sinceMs: number): Promise<Tick[]> {
  const { data } = await sb.from("btc_spot_ticks").select("observed_at, spot, source").gte("observed_at", iso(sinceMs))
    .in("source", ["coinbase", "consolidated"]).order("observed_at", { ascending: true }).limit(2000);
  const rows = (data ?? []) as { observed_at: string; spot: number | string; source: string }[];
  const cb = rows.filter((r) => r.source === "coinbase");
  return (cb.length >= 10 ? cb : rows).map((r) => ({ t: Date.parse(r.observed_at), p: Number(r.spot) }))
    .filter((t) => Number.isFinite(t.t) && t.p > 0).sort((a, b) => a.t - b.t);
}

/** This 15m window's BTC in vs out: Binance from the live window leg, Coinbase/Kraken/Bitstamp from the saved composite row. */
function vol15(c: any | null, bin: SpotVolumeLeg | null, spot: number) {
  if (!c && !bin) return null;
  const f = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? 0 : Number(v));
  const bIn = bin ? bin.buy : f(c?.binance_in_btc), bOut = bin ? bin.sell : f(c?.binance_out_btc);
  const bAvgIn = bin ? bin.avgBuyPrice : c?.binance_avg_in, bAvgOut = bin ? bin.avgSellPrice : c?.binance_avg_out;
  const cIn = f(c?.coinbase_in_btc), cOut = f(c?.coinbase_out_btc);
  const inBtc = bIn + cIn, outBtc = bOut + cOut;
  const wavg = (a: number, pa: unknown, b: number, pb: unknown) => {
    const wa = f(pa) > 0 ? a : 0, wb = f(pb) > 0 ? b : 0;
    return wa + wb > 0 ? (wa * f(pa) + wb * f(pb)) / (wa + wb) : null;
  };
  const avgIn = wavg(bIn, bAvgIn, cIn, c?.coinbase_avg_in), avgOut = wavg(bOut, bAvgOut, cOut, c?.coinbase_avg_out);
  return {
    binance: { inBtc: r2(bIn), outBtc: r2(bOut), avgIn: r2(f(bAvgIn) || null), avgOut: r2(f(bAvgOut) || null) },
    coinbase: c ? { inBtc: r2(cIn), outBtc: r2(cOut), avgIn: r2(f(c.coinbase_avg_in) || null), avgOut: r2(f(c.coinbase_avg_out) || null), partialSample: c.coinbase_partial === true, ageSec: Math.round((Date.now() - Date.parse(c.recorded_at)) / 1000) } : null,
    composite: { inBtc: r2(inBtc), outBtc: r2(outBtc), netBtc: r2(inBtc - outBtc), imbalance: inBtc + outBtc > 0 ? r4((inBtc - outBtc) / (inBtc + outBtc)) : null, avgIn: r2(avgIn), avgOut: r2(avgOut), nowVsAvgInUsd: avgIn != null ? r2(spot - avgIn) : null },
    krakenBtc: c ? r2(f(c.kraken_btc)) : null, bitstampBtc: c ? r2(f(c.bitstamp_btc)) : null,
  };
}

/**
 * The Paper Desk top card, from "Our odds on this strike" down to BTC volume, rebuilt for Astra with the
 * same pure odds core (computeStrikeOdds) and the same saved volume rows. Read-only: nothing is written back.
 */
function deskCard(ws: AstraWindowSec, start: number, spot: number, strike: number, secondsLeft: number, vol: any, d: Desk) {
  const fresh = ws === 900 && vol?.windowStart === start ? vol.window : null;
  const o = computeStrikeOdds(spot, strike, secondsLeft, ws === 300
    ? { windowSec: 300, m1: d.live?.m1 ?? null, m15: d.live?.m15 ?? null, avgBuyPrice: null, avgSellPrice: null, flowImbalance: vol?.m3?.imbalance ?? null, win5VolIn: vol?.w5?.buy ?? null, win5VolOut: vol?.w5?.sell ?? null, stack: d.live?.stack ?? null }
    : { m1: d.live?.m1 ?? null, m15: d.live?.m15 ?? null, avgBuyPrice: fresh?.avgBuyPrice ?? null, avgSellPrice: fresh?.avgSellPrice ?? null, flowImbalance: vol?.m3?.imbalance ?? null, stack: d.live?.stack ?? null },
    d.tape);
  const lean = computeFlowLean(vol?.m3?.imbalance ?? null);
  const c = d.comp && Date.parse(d.comp.window_start) === Math.floor(start / 900_000) * 900_000 ? d.comp : null;
  return {
    ourOdds: {
      upCents: o.upAsk == null ? null : r2(o.upAsk * 100), downCents: o.downAsk == null ? null : r2(o.downAsk * 100),
      warmingUp: o.samples < 30, base: r4(o.pBase), raw: r4(o.pRaw), tilt: r4(o.tilt), timeWeight: r4(o.timeWeight),
      scores: { sma: r2(o.parts.sma), rsi: r2(o.parts.rsi), macd: r2(o.parts.macd), cost: r2(o.parts.cost), flow: r2(o.parts.flow), breakStructure: r2(o.parts.brk), smaStack: r2(o.parts.stk) },
      smaStack10_50_200: o.stackNote, freshCrossAgainstSide: r2(o.stackFlip),
      driftUsdPerMin: r2(o.driftUsdPerMin), usdToStrike: r2(o.distanceUsd), secondsUntilDriftCrosses: r2(o.etaSeconds),
      nowSide: o.side, aCrossWouldMakeIt: o.flipSide, crossRisk: r4(o.flipRisk), flipWarning: o.flipFlag, flipWarningText: o.flipFlag ? o.flipReason : null,
      conviction: r2(o.conviction), cap: r2(o.pCap), capNote: o.calibNote,
    },
    flowLean: { side: lean, last3mImbalance: r4(vol?.m3?.imbalance), windowImbalance: r4(fresh?.imbalance ?? null), historicalWinRate: flowLeanWinRate(lean, ws === 900 ? secondsLeft : 900) },
    btcVolume15mWindow: vol15(c, vol?.windowStart === Math.floor(start / 900_000) * 900_000 ? vol.window : null, spot),
    todaySoFar: d.day?.ok ? { windows: d.day.windows, inBtc: r2(d.day.inBtc), outBtc: r2(d.day.outBtc), netBtc: r2(d.day.netBtc), imbalance: r4(d.day.imbalance), avgIn: r2(d.day.avgIn), avgOut: r2(d.day.avgOut) } : null,
  };
}

async function lastOdds(sb: any, table: "p5_windows" | "live_odds_windows", startMs: number, elapsed: number): Promise<number | null> {
  const { data } = await sb.from(table).select("points").eq("window_start", iso(startMs)).maybeSingle();
  const pts = (data?.points ?? []) as [number, number][];
  const last = pts[pts.length - 1];
  return last && elapsed - last[0] <= 45 ? last[1] / 1000 : null;
}

async function askAstra(input: unknown, key: string): Promise<{ verdict: AstraVerdict } | { error: string }> {
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST", signal: AbortSignal.timeout(120_000),
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: ASTRA_MODEL, store: false, reasoning: { effort: "high" }, max_output_tokens: 12000,
        instructions: "You are a disciplined BTC short-window analyst. The question is NOT which side of the strike the price is on now; lead.priceSide already says that and it is free. The question is whether that lead will still be there at the close, or reverse. Answer UP (closes above strike), DOWN (closes at/below), or NEUTRAL. Do the core analysis in this order, and count how many of these INDEPENDENT readings back the price side and how many oppose it: (a) Trendlines: on 1m and 5m, does price have room to keep going (far from resistance for UP / from support for DOWN, slopes with the move), or is it pressing into the line that should stop it? (b) Volume in vs out: does net taker volume (thisWindow, last1m, last3m) back the move or oppose it? A move against net volume is often a fake pump or fake drop. When lead.volumeTooThinToTrust is true, use last3m instead of thisWindow; if that is also small, count volume as no reading (neither for nor against). (c) Momentum: is it building with the move or fading against it (MACD histogram delta, RSI extremes, wicks and closes of the last candles in cryptoChart.history)? deskCard is the desk's own Paper Desk card, the same numbers the trader watches, and you must read it top to bottom before deciding: ourOdds.nowSide / aCrossWouldMakeIt / crossRisk say which side price is on, which side a cross of the strike would turn it into, and the measured chance price touches the strike before the close; flipWarning true (with flipWarningText) means the desk expects a cross soon; driftUsdPerMin, usdToStrike and secondsUntilDriftCrosses say whether drift is carrying price toward the strike and how long it needs. ourOdds.scores are each -1..+1 with positive = up (sma, rsi, macd, cost = buyers' vs sellers' average price, flow, breakStructure = breaking highs or lows, smaStack); smaStack10_50_200 is the SMA 10/50/200 order and any fresh cross, and freshCrossAgainstSide above 0 warns of a flip. conviction says how much indicators, structure and drift back the current side, and cap is the ceiling the desk allows on that side. flowLean is the last-3-minute taker flow lean with its historical win rate. btcVolume15mWindow is this 15-minute window's BTC in vs out on Binance, Coinbase and the composite, with average in/out prices and nowVsAvgInUsd (negative = buyers underwater, in-flow not pushing); todaySoFar is the same for the New York day. How to use it: a high crossRisk (about 0.6 or more) or flipWarning true means the current lead is NOT safe, so do not call the price side unless volume clearly backs it, and call the flip side when drift, flowLean and composite volume all point across the strike. A low crossRisk with strong conviction and flowLean plus composite volume on the same side is the case for calling the price side. When the scores split (for example smaStack and rsi against flow and breakStructure) and crossRisk is in the middle, answer NEUTRAL. Name the deskCard readings you used in the reason. cryptoChart is the Crypto page chart (BTC 1m, TA v2, trendlines) and you must read all of it too. emaLines are EMA 9/21/55/145/169 with whether spot and the strike sit above or below each and each line's slope; emaStack says whether the fast lines are above the slow ones. An EMA, the vwap, a bollinger band or a fib level sitting between spot and the strike is a level price must get through to cross, and one just beyond spot in the direction of the move is where the move can stall. fib gives the retracement levels of the last 2 hours and of the whole chart, with the nearest level above and below spot. spikesLast60m are the chart's yellow spike dots (a candle at least twice the usual size that broke the channel): a fresh spike against the price side warns of a reversal, a fresh spike with it backs the move, and a spike that was already given back is a fake-out. range and history are the long chart (about 500 minutes): the last 60 minutes bar by bar and older 15-minute bars; use them for where price sits in the bigger move and for the wicks and closes of the latest candles. kalshi15mMarket is the only block here that does NOT come from the BTC price: it is real money traded on Kalshi's 15-minute market (for a 5m call, the 15-minute window this one sits in). flow60s and win15m are contracts bought on UP vs DOWN in the last 60 seconds and this window; cost15m is the average price each side paid, the pool, what Kalshi pays out on each result, and bookLeans, the result on which Kalshi keeps more money. Treat it as a fourth independent reading, (d) Kalshi money: count it as backing the price side when the 60-second flow and the window flow both favour it, as opposing when both favour the other side, and as no reading when they split or trades are few. bookLeans has no proven record here, so mention it but never let it decide alone. chartBetCall is the chart's own BET call with its confidence; it is computed from the same BTC price, so it is not extra evidence. Name the cryptoChart readings you used in the reason. Then weigh the size of the lead: lead.leadSize is tiny, moderate or strong (lead.leadVsNormalMove is the gap divided by a normal BTC move in the time left). Important: taV2 score, ourUpOdds and marketUpPrice are all computed from the same BTC price, so they rise and fall with it; their agreement with the price side is NOT extra evidence. Think it through fully before answering: weigh every block you were given against the others, work out the most likely path of price to the close, and use your own judgement where the readings conflict. The rules that follow are the default; you may depart from them when the full picture clearly says otherwise, and then say in the reason what overrode them. Default: answer the price side when the lead is strong and at most one reading opposes it, or when the lead is moderate and at least one reading backs it with none opposing strongly. Answer NEUTRAL when two or more readings oppose the price side; when the lead is tiny and no reading clearly backs it; or when the readings genuinely split with a moderate lead. Answer the side OPPOSITE to the price only when the lead is tiny or moderate and volume, trendlines and momentum all point to a reversal. Expect NEUTRAL in roughly a quarter to a half of windows: always NEUTRAL is as useless as always repeating the price side. ourOddsVsVenue.record is the measured history of this desk's odds against the venue; when it is null treat any speed advantage as unproven. yourLast10 is your recent record. Use only the supplied data. No news, browsing, invented data, guaranteed profits or order advice. Keep reason and risk short, in English. The reason must start with the trendline, volume or momentum reading that decided it, never with the distance from the strike. A Kalshi money reading may also open the reason.",
        input: JSON.stringify(input),
        text: { format: { type: "json_schema", name: "btc_analysis", strict: true, schema: { type: "object", properties: { bias: { type: "string", enum: ["UP", "DOWN", "NEUTRAL"] }, reason: { type: "string" }, risk: { type: "string" } }, required: ["bias", "reason", "risk"], additionalProperties: false } } },
      }),
    });
    if (!response.ok) return { error: response.status === 401 ? "OpenAI rejected the saved key" : response.status === 429 ? "OpenAI quota or rate limit reached" : response.status === 404 ? "Astra is unavailable for this OpenAI account" : `OpenAI error ${response.status}` };
    const body = await response.json() as { output?: { content?: { type?: string; text?: string }[] }[] };
    const text = body.output?.flatMap((o) => o.content ?? []).filter((c) => c.type === "output_text").map((c) => c.text ?? "").join("") ?? "";
    const v = JSON.parse(text) as { bias?: string; reason?: string; risk?: string };
    // Saved as WAIT (the existing stored value); the screen shows it as NEUTRAL.
    return { verdict: astraVerdictSchema.parse({ bias: v.bias === "NEUTRAL" ? "WAIT" : v.bias, reason: String(v.reason ?? "").slice(0, 700), risk: String(v.risk ?? "").slice(0, 500) }) };
  } catch { return { error: "Astra did not answer in time" }; }
}

/** Fill in real results for finished windows. Free: no OpenAI call. */
async function settle(sb: any, nowMs: number) {
  const { data } = await sb.from("astra_predictions").select("id,window_sec,window_start,strike,bias")
    .is("settled_at", null).not("bias", "is", null).order("window_start", { ascending: false }).limit(30);
  let done = 0;
  for (const row of (data ?? []) as any[]) {
    const ws = Number(row.window_sec) as AstraWindowSec;
    const start = Date.parse(row.window_start);
    const end = start + ws * 1000;
    if (nowMs < end + 5_000) continue;
    let result: AstraSide | null = null;
    let close: number | null = null;
    if (ws === 300) {
      const { fetchPolyUs } = await import("./poly5mBot/poly5mBot.server");
      result = (await fetchPolyUs(start).catch(() => null))?.result ?? null;
    } else {
      const { data: led } = await sb.from("btc_model_predictions").select("outcome").eq("close_time", iso(end))
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      result = led?.outcome === "YES" ? "UP" : led?.outcome === "NO" ? "DOWN" : null;
    }
    if (!result && nowMs > end + 150_000 && row.strike != null) {
      const { data: c } = await sb.from("btc_candles").select("c").eq("tf", "1m").eq("bucket_start", iso(end - 60_000)).limit(1).maybeSingle();
      if (c?.c != null) { close = Number(c.c); result = resultFromClose(ws, Number(row.strike), close); }
    }
    if (!result && nowMs < end + 2 * 3_600_000) continue;
    await sb.from("astra_predictions").update({
      result, close_spot: close, was_correct: scoreAstra(row.bias, result), settled_at: iso(nowMs),
    }).eq("id", row.id).is("settled_at", null);
    done++;
  }
  return done;
}

async function predict(sb: any, ws: AstraWindowSec, key: string, shared: { c1: TCandle[]; c5: TCandle[]; vol: Awaited<ReturnType<typeof loadBtcSpotVolume>> | null; spot: number; desk: Desk; chart: Chart }, dry = false) {
  const nowMs = Date.now();
  const start = Math.floor(nowMs / (ws * 1000)) * ws * 1000;
  const elapsed = Math.round((nowMs - start) / 1000);
  let strike: number | null = null;
  let marketUp: number | null = null;
  if (ws === 300) {
    const { fetchPolyUs } = await import("./poly5mBot/poly5mBot.server");
    const ev = await fetchPolyUs(start).catch(() => null);
    strike = ev?.strike ?? null;
    marketUp = ev?.book.upAsk ?? null;
  } else {
    const { data: led } = await sb.from("btc_model_predictions").select("strike").eq("close_time", iso(start + 900_000))
      .order("created_at", { ascending: false }).limit(1).maybeSingle();
    strike = led?.strike != null ? Number(led.strike) : null;
    const [{ tickerForWindowClose }, { fetchLiveYesMid }] = await Promise.all([import("./marketIntel/windowMapping"), import("./kalshiLiveQuote.server")]);
    const ticker = tickerForWindowClose(start + 900_000);
    marketUp = ticker ? await fetchLiveYesMid(ticker) : null;
  }
  if (!strike || !(strike > 0)) return { ws, skipped: "strike not ready" };

  // Claim the window before paying for a call: the unique (window_sec, window_start) row allows exactly one.
  // dry = check run from the sandbox: no row is claimed or written.
  const { data: claim, error: claimErr } = dry ? { data: { id: null }, error: null } : await sb.from("astra_predictions")
    .insert({ window_sec: ws, window_start: iso(start), seconds_left: ws - elapsed, spot: shared.spot, strike, market_up: marketUp, model: ASTRA_MODEL })
    .select("id").maybeSingle();
  if (claimErr || !claim) return { ws, skipped: "already called" };

  const [ourUp, edge, { data: past }] = await Promise.all([
    lastOdds(sb, ws === 300 ? "p5_windows" : "live_odds_windows", start, elapsed).catch(() => null),
    loadOddsEdge(sb, ws).catch(() => null),
    sb.from("astra_predictions").select("bias,result").eq("window_sec", ws).not("result", "is", null).not("bias", "is", null)
      .order("window_start", { ascending: false }).limit(10),
  ]);
  const ta = shared.c1.length >= 30 && shared.c5.length >= 30 ? computeTaScore(shared.c1, shared.c5) : null;
  const vol = shared.vol?.ok ? shared.vol : null;
  const winLeg = ws === 300 ? (vol?.w5Start === start ? vol.w5 : null) : (vol?.windowStart === start ? vol.window : null);
  let desk: ReturnType<typeof deskCard> | null = null;
  try { desk = deskCard(ws, start, shared.spot, strike, ws - elapsed, vol, shared.desk); } catch { desk = null; }
  const m15 = vol?.m15;
  const lead = leadFacts({
    spot: shared.spot, strike, atr1m: ta?.atr1m ?? null, secondsLeft: ws - elapsed, elapsedSec: elapsed,
    windowBtc: winLeg ? winLeg.buy + winLeg.sell : null, btcLast15m: m15 ? m15.buy + m15.sell : null,
  });
  const compact = (cs: TCandle[], n: number) => cs.slice(-n).map((c) => [new Date(c.t).toISOString().slice(11, 16), r2(c.o), r2(c.h), r2(c.l), r2(c.c), r2(c.v)]);
  const inputs = {
    timeframe: ws === 300 ? "5m" : "15m", capturedAt: iso(nowMs), closesAt: iso(start + ws * 1000), secondsLeft: ws - elapsed,
    spot: r2(shared.spot), strike: r2(strike), deltaUsd: r2(shared.spot - strike),
    lead: lead && { ...lead, leadUsd: r2(lead.leadUsd), normalMoveToCloseUsd: r2(lead.normalMoveToCloseUsd), leadVsNormalMove: r2(lead.leadVsNormalMove), windowVolumeBtc: r2(lead.windowVolumeBtc), usualVolumeByNowBtc: r2(lead.usualVolumeByNowBtc) },
    ourUpOdds: r4(ourUp), marketUpPrice: r4(marketUp),
    deskCard: desk,
    cryptoChart: (() => {
      let view: ReturnType<typeof chartView> = null;
      try { view = chartView(shared.chart.all1m, shared.spot, strike, nowMs); } catch { view = null; }
      // The chart's Kalshi rows describe Kalshi's 15m market: for a 5m call it is the 15m window this 5m window sits in.
      return { ...(view ?? {}), kalshi15mMarket: kalshiRows(shared.chart.kalshi), chartBetCall: shared.chart.call ?? "not available: no Crypto chart was open in the last 45 seconds" };
    })(),
    ourOddsVsVenue: {
      venue: ws === 300 ? "Polymarket" : "Kalshi", gapNow: ourUp != null && marketUp != null ? r4(ourUp - marketUp) : null,
      record: edge && edge.windows >= EDGE_MIN_WINDOWS ? edge : null,
    },
    taV2: ta ? { score: r2(ta.score), confidence: r2(ta.confidence), reasons: ta.reasons.slice(0, 10), rsi1m: r2(ta.rsi1m), rsi5m: r2(ta.rsi5m), macd5mHist: r2(ta.macd5mHist), macd5mHistDelta: r2(ta.macd5mHistDelta), vwapDistPct: r4(ta.vwapDistPct), trendAlignScore: r2(ta.trendAlignScore), bb5mPctB: r4(ta.bb5mPctB), atr1m: r2(ta.atr1m) } : null,
    trendlines1m: lines(shared.c1), trendlines5m: lines(shared.c5),
    volume: { thisWindow: leg(winLeg), last1m: leg(vol?.m1), last3m: leg(vol?.m3), last15m: leg(vol?.m15) },
    candles5m: compact(shared.c5, 12),
    yourLast10: ((past ?? []) as any[]).map((p) => `${p.bias === "WAIT" ? "NEUTRAL" : p.bias}->${p.result}`),
  };
  const out = await askAstra(inputs, key);
  const patch = "verdict" in out
    ? { bias: out.verdict.bias, reason: out.verdict.reason, risk: out.verdict.risk, our_up: ourUp, inputs, captured_at: iso(nowMs) }
    : { error: out.error, our_up: ourUp, inputs, captured_at: iso(nowMs) };
  if (dry) return { ws, inputs, out };
  await sb.from("astra_predictions").update(patch).eq("id", claim.id);
  return { ws, ...("verdict" in out ? { bias: out.verdict.bias } : { error: out.error }) };
}

export async function runAstraAutoTick(force = false, dry = false) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const sb = supabaseAdmin as any;
  const nowMs = Date.now();
  const settled = await settle(sb, nowMs).catch(() => 0);
  const { data: st } = await sb.from("astra_settings").select("auto_enabled").eq("id", 1).maybeSingle();
  if (!st?.auto_enabled && !force) return { enabled: false, settled };
  const key = process.env["OPENAI_API_KEY"];
  if (!key) return { enabled: true, settled, error: "OPENAI_API_KEY missing" };
  const due = ([300, 900] as const).filter((ws) => astraDue(ws, Math.round((nowMs % (ws * 1000)) / 1000)));
  if (!due.length) return { enabled: true, settled, calls: [] };
  // Skip the shared reads when every due window already has its call.
  const { data: have } = await sb.from("astra_predictions").select("window_sec,window_start")
    .in("window_start", due.map((ws) => iso(Math.floor(nowMs / (ws * 1000)) * ws * 1000))).gte("created_at", iso(nowMs - 900_000));
  const todo = due.filter((ws) => !((have ?? []) as any[]).some((h) => Number(h.window_sec) === ws && Date.parse(h.window_start) === Math.floor(nowMs / (ws * 1000)) * ws * 1000));
  if (!todo.length && !dry) return { enabled: true, settled, calls: [] };
  if (dry) todo.splice(0, todo.length, 300, 900);

  const [all1m, c5, volR, tape, live, comp, day, tick, kalshi, callRow] = await Promise.all([
    candles(sb, "1m", 500), candles(sb, "5m", 120), loadBtcSpotVolume().catch(() => null),
    loadTape(sb, nowMs - 600_000).catch(() => [] as Tick[]), loadBtcFlowLeanLive().catch(() => null),
    sb.from("btc_composite_flow_log").select("*").order("recorded_at", { ascending: false }).limit(1).maybeSingle().then((r: any) => r.data ?? null, () => null),
    loadCompositeDayTotals(sb).catch(() => null),
    sb.from("btc_spot_ticks").select("spot").in("source", ["coinbase", "consolidated"])
      .gte("observed_at", iso(nowMs - 30_000)).order("observed_at", { ascending: false }).limit(1).maybeSingle(),
    loadKalshiImpliedSpot().catch(() => null),
    sb.from("btc_side_ticks").select("reco_side,reco_conf_pct,created_at").gte("created_at", iso(nowMs - 45_000))
      .order("created_at", { ascending: false }).limit(1).maybeSingle().then((r: any) => r.data ?? null, () => null),
  ]);
  // TA v2 and the trendline read keep their existing 240-candle input; the longer history is for the chart view only.
  const c1 = all1m.slice(-240);
  const call = callRow ? { side: callRow.reco_side ?? null, confidencePct: r2(callRow.reco_conf_pct), ageSec: Math.round((nowMs - Date.parse(callRow.created_at)) / 1000) } : null;
  const spot = tick?.data?.spot != null ? Number(tick.data.spot) : c1[c1.length - 1]?.c ?? null;
  if (!spot) return { enabled: true, settled, error: "no BTC price" };
  const calls = await Promise.all(todo.map((ws) => predict(sb, ws, key, { c1, c5, vol: volR, spot, desk: { tape, live, comp, day }, chart: { all1m, kalshi, call } }, dry).catch((e) => ({ ws, error: String(e?.message ?? e) }))));
  return { enabled: true, settled, calls };
}
