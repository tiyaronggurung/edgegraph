import { ASTRA_MODEL, astraVerdictSchema, snapshotIsCurrent, type AstraResult, type AstraSnapshot } from "./astraBtc";

// Best-effort per-isolate coalescing/cooldown. No scheduled or automatic paid calls.
const requests = new Map<string, { at: number; promise: Promise<AstraResult> }>();
export async function analyzeSnapshot(s: AstraSnapshot, userId: string, key: string): Promise<AstraResult> {
  if (!snapshotIsCurrent(s, Date.now())) return { ok: false, error: "Market snapshot expired. Refresh and try again." };
  const id = `${userId}:${s.windowSec}`;
  const previous = requests.get(id);
  if (previous && Date.now() - previous.at < 60_000) return { ok: false, error: "Please wait one minute between Astra analyses." };
  for (const [k, v] of requests) if (Date.now() - v.at > 60_000) requests.delete(k);
  const promise = callOpenAi(s, key);
  requests.set(id, { at: Date.now(), promise });
  return promise;
}
async function callOpenAi(s: AstraSnapshot, key: string): Promise<AstraResult> {
  try {
    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST", signal: AbortSignal.timeout(45_000),
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: ASTRA_MODEL, store: false, reasoning: { effort: "low" }, max_output_tokens: 1800,
        instructions: "You are a cautious BTC market analyst. Assess whether BTC will close ABOVE the supplied strike at the end of this fixed window (UP), or at/below it (DOWN). WAIT when evidence is weak or conflicting. Use only the supplied timestamped snapshot. No live news, browsing, invented data, claimed backtest, guaranteed profits, order advice, or calibrated probability. The supplied ourUp is this desk's own probability, recalculated live from spot price, time left, volatility and taker volume, and built to move before the venue reprices; its edge over the venue is still being measured, so weigh it as evidence, not truth. Market price is not certainty. Explicitly describe missing evidence, volume/price divergence and reversal risk where relevant. Your output is an experimental read-only opinion, never an instruction to trade. Keep reason and risk concise in English.",
        input: JSON.stringify({ ...s, closesAt: s.windowStart + s.windowSec * 1000, secondsLeft: Math.max(0, Math.round((s.windowStart + s.windowSec * 1000 - s.capturedAt) / 1000)), deltaUsd: s.spot - s.strike }),
        text: { format: { type: "json_schema", name: "btc_analysis", strict: true, schema: { type: "object", properties: { bias: { type: "string", enum: ["UP", "DOWN", "WAIT"] }, reason: { type: "string" }, risk: { type: "string" } }, required: ["bias", "reason", "risk"], additionalProperties: false } } },
      }),
    });
    if (!response.ok) return { ok: false, error: response.status === 401 ? "OpenAI rejected the saved key." : response.status === 429 ? "OpenAI quota or rate limit reached. Check your OpenAI billing." : response.status === 404 ? "Astra is unavailable for this OpenAI account. No substitute model was used." : "OpenAI analysis is temporarily unavailable." };
    const body = await response.json() as { output?: { content?: { type?: string; text?: string }[] }[] };
    const text = body.output?.flatMap(o => o.content ?? []).filter(c => c.type === "output_text").map(c => c.text ?? "").join("") ?? "";
    const verdict = astraVerdictSchema.parse(JSON.parse(text));
    return { ok: true, verdict, snapshot: s, analyzedAt: Date.now(), model: ASTRA_MODEL };
  } catch { return { ok: false, error: "Astra did not return a valid analysis in time. Existing odds and trading are unaffected." }; }
}
