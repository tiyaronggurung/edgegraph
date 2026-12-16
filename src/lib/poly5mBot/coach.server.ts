// Astra coach: Astra reviews the 5m bot's settled trades and proposes skip rules; only rules that hold up on
// trades Astra never saw become active. The bot tick only READS the active rules; Astra is never called there.
import { COACH_FIELDS, COACH_VALUES, cleanRules, coachFeatures, coachStat, validateRules, type CoachField, type CoachRule, type CoachTrade } from "./coach";

const MODEL = "gpt-6.3-astra";
type Row = CoachTrade & { t: number; exit: string; key: string };

async function loadTrades(sb: any): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; from < 60_000; from += 1000) {
    const { data, error } = await sb.from("p5_positions").select("id,opened_at,side,entry_px,cost,situation,exit_kind,pnl")
      .eq("settled", true).not("pnl", "is", null).order("id").range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as any[]) {
      const t = Date.parse(r.opened_at), cost = Number(r.cost);
      const f = coachFeatures(String(r.situation ?? ""), String(r.side), Number(r.entry_px), t);
      if (f && cost > 0 && Number.isFinite(t)) rows.push({ t, f, cost, pnl: Number(r.pnl), exit: r.exit_kind ?? "?", key: String(r.situation) });
    }
    if ((data ?? []).length < 1000) break;
  }
  return rows.sort((a, b) => a.t - b.t);
}

function groupBy(xs: Row[], keyOf: (x: Row) => string, minN = 1) {
  const m = new Map<string, Row[]>();
  for (const x of xs) { const k = keyOf(x); const g = m.get(k); if (g) g.push(x); else m.set(k, [x]); }
  return Object.fromEntries([...m.entries()].filter(([, g]) => g.length >= minN).sort().map(([k, g]) => [k, coachStat(g)]));
}

export async function activeCoachRules(sb: any): Promise<CoachRule[]> {
  const { data } = await sb.from("p5_astra_coach").select("rules").eq("status", "active").order("id", { ascending: false }).limit(1).maybeSingle();
  return cleanRules(data?.rules);
}

export async function runAstraCoach(sb: any, runKey: string): Promise<{ status: string; error?: string }> {
  const key = process.env["OPENAI_API_KEY"];
  if (!key) return { status: "error", error: "OpenAI key missing" };
  // Claim the run before paying for the call: the unique run_key allows exactly one.
  const { data: claim, error: claimErr } = await sb.from("p5_astra_coach").insert({ run_key: runKey, model: MODEL }).select("id").maybeSingle();
  if (claimErr || !claim) return { status: "skipped" };
  const fail = async (error: string) => { await sb.from("p5_astra_coach").update({ status: "error", error }).eq("id", claim.id); return { status: "error", error }; };
  try {
    const rows = await loadTrades(sb);
    if (rows.length < 500) return await fail("Not enough settled trades yet");
    const cut = Math.floor(rows.length * 0.7);
    const train = rows.slice(0, cut), unseen = rows.slice(cut);
    const pairFields = COACH_FIELDS.filter((x) => x !== "hour");
    const pairs: Record<string, unknown> = {};
    for (let i = 0; i < pairFields.length; i++) for (let k = i + 1; k < pairFields.length; k++) {
      const a = pairFields[i] as CoachField, b = pairFields[k] as CoachField;
      pairs[`${a}&${b}`] = groupBy(train, (x) => `${x.f[a]}&${x.f[b]}`, 40);
    }
    const payload = {
      strategy: "5m Polymarket BTC paper bot 'Strategy 3'. Per 5-minute window: one entry between 45s and 210s when our own odds for a side are >=65% and Polymarket's ask is at least 5c below our odds; buy at the ask. Take profit when the side's bid reaches 88c. Rescue hedge: if our odds for the held side fall to <=38% and the opposite ask is <=50c, buy the opposite side. Otherwise hold to settlement.",
      currentLearning: "Entries are bucketed by situation key conv|edge|time|flow|area|vol. After 20 results a situation is blocked when its smoothed win rate does not beat the average price paid plus 1c. The trades below were actually taken, i.e. already after that blocking and after any earlier coach rules.",
      fieldMeaning: { conv: "our odds on the side at entry", edge: "our odds minus Polymarket ask", time: "early = entry before 120s, mid = after", flow: "taker flow agrees(+)/opposes(-) the side", area: "odds-chart area agrees(+)/opposes(-)", vol: "fast = last-2-minute range >= 0.08% of price", px: "entry price paid in cents", hour: "New York hour of entry", pnlPerDollar: "average profit per $1 staked after take-profit/rescue/settlement, before fees" },
      period: { from: new Date(train[0]?.t ?? 0).toISOString(), to: new Date(train[train.length - 1]?.t ?? 0).toISOString() },
      overall: coachStat(train), byExit: groupBy(train, (x) => x.exit),
      byField: Object.fromEntries(COACH_FIELDS.map((fl) => [fl, groupBy(train, (x) => x.f[fl])])),
      byPair: pairs, bySituationKey: groupBy(train, (x) => x.key, 10),
    };
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODEL, store: false, reasoning: { effort: "high" }, max_output_tokens: 20000,
        instructions: `You coach a trading bot. You are given aggregated real results for the first 70% of its trades. Find entry skip rules that raise profit per dollar. Each rule skips entries matching ALL of its conditions (1 to 3 conditions). Your rules are then scored automatically on the unseen last 30%: a rule goes live only if the trades it skips earn less per dollar than the bot's average there on at least 30 trades, and together the rules must leave at least a quarter of entries on. So propose only rules backed by large samples and a clear gap; prefer a few strong rules, most valuable first; propose none if nothing is convincing. Prices near or above the 88c take-profit leave little upside; fees and slippage of about 1-2c per contract are not in the numbers, so thin-margin groups are worse than they look. Allowed fields and values: ${JSON.stringify(COACH_VALUES)}. Use only the supplied numbers. In otherIdeas list changes you cannot express as skip rules (exits, timing, sizing, learning method), each with its evidence. Concise English.`,
        input: JSON.stringify(payload),
        text: { format: { type: "json_schema", name: "coach_review", strict: true, schema: { type: "object", additionalProperties: false, required: ["summary", "rules", "otherIdeas"], properties: {
          summary: { type: "string" },
          rules: { type: "array", items: { type: "object", additionalProperties: false, required: ["why", "conditions"], properties: { why: { type: "string" }, conditions: { type: "array", items: { type: "object", additionalProperties: false, required: ["field", "value"], properties: { field: { type: "string", enum: COACH_FIELDS }, value: { type: "string" } } } } } } },
          otherIdeas: { type: "array", items: { type: "string" } },
        } } } },
      }),
    });
    if (!res.ok) return await fail(res.status === 401 ? "OpenAI rejected the saved key" : res.status === 429 ? "OpenAI quota or rate limit reached" : `OpenAI error ${res.status}`);
    const body = await res.json() as { output?: { content?: { type?: string; text?: string }[] }[] };
    const text = body.output?.flatMap((o) => o.content ?? []).filter((c) => c.type === "output_text").map((c) => c.text ?? "").join("") ?? "";
    const out = JSON.parse(text) as { summary?: string; rules?: unknown; otherIdeas?: unknown };
    const v = validateRules(cleanRules(out.rules), unseen);
    const status = v.kept.length ? "active" : "rejected";
    if (status === "active") await sb.from("p5_astra_coach").update({ status: "replaced" }).eq("status", "active");
    await sb.from("p5_astra_coach").update({
      status, summary: String(out.summary ?? "").slice(0, 1500), rules: v.kept,
      ideas: (Array.isArray(out.otherIdeas) ? out.otherIdeas : []).slice(0, 8).map((s) => String(s).slice(0, 500)),
      scores: { trades: rows.length, studied: train.length, unseen: unseen.length, unseenFrom: new Date(unseen[0]?.t ?? 0).toISOString(), asIs: v.asIs, withRules: v.withRules, perRule: v.perRule },
    }).eq("id", claim.id);
    return { status };
  } catch (e) {
    console.error("astra coach", e);
    return await fail("Astra review failed");
  }
}

/** One automatic review per UTC day while the coach switch is on. */
export async function maybeDailyAstraCoach(sb: any) {
  const runKey = `auto-${new Date().toISOString().slice(0, 10)}`;
  const [{ data: st }, { data: have }] = await Promise.all([
    sb.from("p5_settings").select("astra_coach").eq("id", 1).maybeSingle(),
    sb.from("p5_astra_coach").select("id").eq("run_key", runKey).maybeSingle(),
  ]);
  if (!st?.astra_coach || have) return null;
  return runAstraCoach(sb, runKey);
}
