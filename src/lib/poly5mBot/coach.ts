// Astra coach for the 5m bot. Pure: rule shape, matching, and the out-of-sample check a rule must pass before the bot obeys it.
export const COACH_VALUES = {
  conv: ["c65-70", "c70-80", "c80+"], edge: ["e5-10", "e10-20", "e20+"], time: ["early", "mid"],
  flow: ["flow+", "flow-", "flow?"], area: ["area+", "area-", "area?"], vol: ["fast", "calm", "vol?"],
  side: ["UP", "DOWN"], px: ["<=55", "56-70", ">70"], hour: Array.from({ length: 24 }, (_, h) => String(h)),
} as const;
export type CoachField = keyof typeof COACH_VALUES;
export const COACH_FIELDS = Object.keys(COACH_VALUES) as CoachField[];
export type CoachFeatures = Record<CoachField, string>;
export type CoachRule = { why: string; conditions: { field: CoachField; value: string }[] };
export type CoachTrade = { f: CoachFeatures; cost: number; pnl: number };
export type CoachStat = { n: number; winPct: number | null; pnlPerDollar: number | null };

export const COACH_MIN_SKIPPED = 30; // unseen trades a rule must cover
export const COACH_MIN_KEPT_SHARE = 0.25; // the rules together may never switch off more than 75% of entries

const nyHour = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hour12: false });

/** Entry features from the bot's situation key (conv|edge|time|flow|area|vol), side, price paid and entry time. */
export function coachFeatures(key: string, side: string, px: number, atMs: number): CoachFeatures | null {
  const k = key.split("|");
  const [conv, edge, time, flow, area, vol] = k;
  if (!conv || !edge || !time || !flow || !area || !vol) return null;
  return { conv, edge, time, flow, area, vol, side, px: px <= 0.55 ? "<=55" : px <= 0.7 ? "56-70" : ">70", hour: String(Number(nyHour.format(new Date(atMs))) % 24) };
}

export const ruleLabel = (r: CoachRule) => r.conditions.map((c) => `${c.field}=${c.value}`).join(" & ");
export const ruleHits = (r: CoachRule, f: CoachFeatures) => r.conditions.length > 0 && r.conditions.every((c) => f[c.field] === c.value);
export const blockingRule = (rules: CoachRule[], f: CoachFeatures): CoachRule | null => rules.find((r) => ruleHits(r, f)) ?? null;

export function coachStat(xs: CoachTrade[]): CoachStat {
  const n = xs.length;
  if (!n) return { n: 0, winPct: null, pnlPerDollar: null };
  const per = xs.reduce((s, x) => s + x.pnl / x.cost, 0);
  return { n, winPct: Math.round((1000 * xs.filter((x) => x.pnl > 0).length) / n) / 10, pnlPerDollar: Math.round((per / n) * 10000) / 10000 };
}

/** Keep only well-formed rules: known fields and values, 1 to 3 conditions. */
export function cleanRules(raw: unknown): CoachRule[] {
  if (!Array.isArray(raw)) return [];
  const out: CoachRule[] = [];
  for (const r of raw as { why?: unknown; conditions?: unknown }[]) {
    const cs = Array.isArray(r?.conditions) ? (r.conditions as { field?: string; value?: string }[]) : [];
    if (cs.length < 1 || cs.length > 3) continue;
    if (!cs.every((c) => c.field != null && c.field in COACH_VALUES && (COACH_VALUES[c.field as CoachField] as readonly string[]).includes(String(c.value)))) continue;
    out.push({ why: String(r.why ?? "").slice(0, 400), conditions: cs.map((c) => ({ field: c.field as CoachField, value: String(c.value) })) });
  }
  return out.slice(0, 12);
}

/**
 * Score proposed rules on trades the proposer never saw. A rule is kept only if the trades it would skip
 * earned less per dollar than the bot's average there, on enough trades, and enough entries stay switched on.
 */
export function validateRules(rules: CoachRule[], unseen: CoachTrade[]) {
  const asIs = coachStat(unseen);
  const kept: CoachRule[] = [];
  const perRule = rules.map((r) => {
    const skipped = coachStat(unseen.filter((x) => ruleHits(r, x.f)));
    const remaining = unseen.filter((x) => !blockingRule([...kept, r], x.f)).length;
    const ok = skipped.n >= COACH_MIN_SKIPPED && asIs.pnlPerDollar != null && skipped.pnlPerDollar != null
      && skipped.pnlPerDollar < asIs.pnlPerDollar && remaining >= unseen.length * COACH_MIN_KEPT_SHARE;
    if (ok) kept.push(r);
    return { rule: ruleLabel(r), kept: ok, skipped };
  });
  return { kept, asIs, withRules: coachStat(unseen.filter((x) => !blockingRule(kept, x.f))), perRule };
}
