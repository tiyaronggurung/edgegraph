// Astra's automatic per-window BTC calls (5m + 15m). Runs on its own cron, behind astra_settings.auto_enabled.
// Reads the same candles, TA v2, trendlines and taker volume the Crypto page shows; writes only astra_* tables.
// Advisory only: nothing here is read by odds, Model, Study or any order path.
import { ASTRA_MODEL, astraVerdictSchema, type AstraVerdict } from "./astraBtc";
import { astraDue, resultFromClose, scoreAstra, type AstraSide, type AstraWindowSec } from "./astraAuto";
import { computeTaScore } from "./ta/taEngine";
import { detectTrendlines } from "./ta/trendlines";
import type { Candle as TCandle } from "./ta/chartSignals";
import { loadBtcSpotVolume, type SpotVolumeLeg } from "./btcSpotVolume.functions";
import { EDGE_MIN_WINDOWS } from "./oddsEdge";
import { loadOddsEdge } from "./oddsEdge.server";

const r2 = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);
const r4 = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 10000) / 10000);
const iso = (ms: number) => new Date(ms).toISOString();

async function candles(sb: any, tf: "1m" | "5m", limit: number): Promise<TCandle[]> {
  const { data } = await sb.from("btc_candles").select("bucket_start,o,h,l,c,v").eq("tf", tf)
    .order("bucket_start", { ascending: false }).limit(limit);
  return ((data ?? []) as any[]).map((r) => ({
    t: Date.parse(r.bucket_start), o: Number(r.o), h: Number(r.h), l: Number(r.l), c: Number(r.c),
    v: r.v == null ? 0 : Number(r.v),
  })).sort((a, b) => a.t - b.t);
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

async function lastOdds(sb: any, table: "p5_windows" | "live_odds_windows", startMs: number, elapsed: number): Promise<number | null> {
  const { data } = await sb.from(table).select("points").eq("window_start", iso(startMs)).maybeSingle();
  const pts = (data?.points ?? []) as [number, number][];
  const last = pts[pts.length - 1];
  return last && elapsed - last[0] <= 45 ? last[1] / 1000 : null;
}

async function askAstra(input: unknown, key: string): Promise<{ verdict: AstraVerdict } | { error: string }> {
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST", signal: AbortSignal.timeout(40_000),
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: ASTRA_MODEL, store: false, reasoning: { effort: "low" }, max_output_tokens: 1800,
        instructions: "You are a disciplined BTC short-window analyst. Decide whether BTC will close ABOVE the supplied strike at the end of this fixed window (UP) or at/below it (DOWN). Use only the supplied timestamped data: spot vs strike and time left, TA v2 confluence score, 1m and 5m trendline support/resistance, taker volume in vs out (a move against net volume is often a fake pump or fake drop), the recent candles, and the recent track record of your own calls. ourUpOdds is this desk's OWN probability, recalculated live from the spot tape, time left, volatility and taker volume in vs out; it is built to move before the venue reprices. marketUpPrice is the venue's price (Kalshi for 15m, Polymarket for 5m). ourOddsVsVenue.gapNow is ours minus the venue: a wide gap can mean the venue has not caught up yet, or that our line is on a fake move. ourOddsVsVenue.record is the measured history over recent settled windows (who showed the winner first, median lead in seconds, squared miss where lower is better, fake-outs, who was right when the two disagreed): lean on ourUpOdds over the venue only as far as that record supports, and when record is null treat our speed advantage as unproven. Commit to UP or DOWN whenever the evidence leans one way; answer WAIT only when it is genuinely balanced. No news, browsing, invented data, guaranteed profits or order advice. Keep reason and risk short, in English, naming the two or three inputs that decided it.",
        input: JSON.stringify(input),
        text: { format: { type: "json_schema", name: "btc_analysis", strict: true, schema: { type: "object", properties: { bias: { type: "string", enum: ["UP", "DOWN", "WAIT"] }, reason: { type: "string" }, risk: { type: "string" } }, required: ["bias", "reason", "risk"], additionalProperties: false } } },
      }),
    });
    if (!response.ok) return { error: response.status === 401 ? "OpenAI rejected the saved key" : response.status === 429 ? "OpenAI quota or rate limit reached" : response.status === 404 ? "Astra is unavailable for this OpenAI account" : `OpenAI error ${response.status}` };
    const body = await response.json() as { output?: { content?: { type?: string; text?: string }[] }[] };
    const text = body.output?.flatMap((o) => o.content ?? []).filter((c) => c.type === "output_text").map((c) => c.text ?? "").join("") ?? "";
    const v = JSON.parse(text) as AstraVerdict;
    return { verdict: astraVerdictSchema.parse({ bias: v.bias, reason: String(v.reason ?? "").slice(0, 700), risk: String(v.risk ?? "").slice(0, 500) }) };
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

async function predict(sb: any, ws: AstraWindowSec, key: string, shared: { c1: TCandle[]; c5: TCandle[]; vol: Awaited<ReturnType<typeof loadBtcSpotVolume>> | null; spot: number }) {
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
  const { data: claim, error: claimErr } = await sb.from("astra_predictions")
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
  const compact = (cs: TCandle[], n: number) => cs.slice(-n).map((c) => [new Date(c.t).toISOString().slice(11, 16), r2(c.o), r2(c.h), r2(c.l), r2(c.c), r2(c.v)]);
  const inputs = {
    timeframe: ws === 300 ? "5m" : "15m", capturedAt: iso(nowMs), closesAt: iso(start + ws * 1000), secondsLeft: ws - elapsed,
    spot: r2(shared.spot), strike: r2(strike), deltaUsd: r2(shared.spot - strike),
    ourUpOdds: r4(ourUp), marketUpPrice: r4(marketUp),
    ourOddsVsVenue: {
      venue: ws === 300 ? "Polymarket" : "Kalshi", gapNow: ourUp != null && marketUp != null ? r4(ourUp - marketUp) : null,
      record: edge && edge.windows >= EDGE_MIN_WINDOWS ? edge : null,
    },
    taV2: ta ? { score: r2(ta.score), confidence: r2(ta.confidence), reasons: ta.reasons.slice(0, 10), rsi1m: r2(ta.rsi1m), rsi5m: r2(ta.rsi5m), macd5mHist: r2(ta.macd5mHist), macd5mHistDelta: r2(ta.macd5mHistDelta), vwapDistPct: r4(ta.vwapDistPct), trendAlignScore: r2(ta.trendAlignScore), bb5mPctB: r4(ta.bb5mPctB), atr1m: r2(ta.atr1m) } : null,
    trendlines1m: lines(shared.c1), trendlines5m: lines(shared.c5),
    volume: { thisWindow: leg(winLeg), last1m: leg(vol?.m1), last3m: leg(vol?.m3), last15m: leg(vol?.m15) },
    candles1m: compact(shared.c1, 20), candles5m: compact(shared.c5, 12),
    yourLast10: ((past ?? []) as any[]).map((p) => `${p.bias}->${p.result}`),
  };
  const out = await askAstra(inputs, key);
  const patch = "verdict" in out
    ? { bias: out.verdict.bias, reason: out.verdict.reason, risk: out.verdict.risk, our_up: ourUp, inputs, captured_at: iso(nowMs) }
    : { error: out.error, our_up: ourUp, inputs, captured_at: iso(nowMs) };
  await sb.from("astra_predictions").update(patch).eq("id", claim.id);
  return { ws, ...("verdict" in out ? { bias: out.verdict.bias } : { error: out.error }) };
}

export async function runAstraAutoTick(force = false) {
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
  if (!todo.length) return { enabled: true, settled, calls: [] };

  const [c1, c5, volR, tick] = await Promise.all([
    candles(sb, "1m", 240), candles(sb, "5m", 120), loadBtcSpotVolume().catch(() => null),
    sb.from("btc_spot_ticks").select("spot").in("source", ["coinbase", "consolidated"])
      .gte("observed_at", iso(nowMs - 30_000)).order("observed_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const spot = tick?.data?.spot != null ? Number(tick.data.spot) : c1[c1.length - 1]?.c ?? null;
  if (!spot) return { enabled: true, settled, error: "no BTC price" };
  const calls = await Promise.all(todo.map((ws) => predict(sb, ws, key, { c1, c5, vol: volR, spot }).catch((e) => ({ ws, error: String(e?.message ?? e) }))));
  return { enabled: true, settled, calls };
}
