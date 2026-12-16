// 5m Polymarket paper bot panel (PAPER ONLY): switch, stake, status, trade log, situation table.
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { MIN_SAMPLES, breakEven, smoothedWinRate } from "@/lib/poly5mBot/learn";
import { paperStats, readAllStatsPositions } from "@/lib/poly5mBot/stats";
import { ruleLabel, type CoachRule, type CoachStat } from "@/lib/poly5mBot/coach";
import { runAstraCoachNow } from "@/lib/poly5mBot/coach.functions";

const db = supabase as any;
const usd = (v: number) => `${v < 0 ? "-" : "+"}$${Math.abs(v).toFixed(2)}`;

export function Poly5mBotPanel({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const [stakeIn, setStakeIn] = useState<string>("");
  const { data } = useQuery({
    queryKey: ["poly5m-bot"],
    enabled: isAdmin,
    refetchInterval: 5000,
    queryFn: async () => {
      const [s, pos, sit, coach] = await Promise.all([
        db.from("p5_settings").select("*").eq("id", 1).maybeSingle(),
        db.from("p5_positions").select("*").order("window_start", { ascending: false }).limit(50),
        db.from("p5_situations").select("*").order("n", { ascending: false }).limit(60),
        db.from("p5_astra_coach").select("id,status,summary,rules,ideas,scores,error,created_at").order("id", { ascending: false }).limit(6),
      ]);
      return { s: s.data, pos: (pos.data ?? []) as any[], sit: (sit.data ?? []) as any[], coach: (coach.data ?? []) as any[] };
    },
  });
  const statsQuery = useQuery({
    queryKey: ["poly5m-bot-stats"],
    enabled: isAdmin,
    refetchInterval: 30000,
    queryFn: () => readAllStatsPositions(async (from, to) => {
      const { data, error } = await db.from("p5_positions")
        .select("settled,pnl,window_start").eq("settled", true).not("pnl", "is", null)
        .order("window_start", { ascending: true }).order("id", { ascending: true }).range(from, to);
      if (error) throw error;
      return data ?? [];
    }),
  });
  const review = useMutation({
    mutationFn: () => runAstraCoachNow(),
    onSuccess: (r) => { r.ok ? toast.success(r.status === "active" ? "Astra's new rules are live" : "Astra reviewed; no new rule held up") : toast.error(r.error ?? "Astra review failed"); },
    onError: () => toast.error("Astra review failed"),
    onSettled: () => qc.invalidateQueries({ queryKey: ["poly5m-bot"] }),
  });
  if (!isAdmin) return null;
  const s = data?.s;
  const pos = data?.pos ?? [];
  const stats = statsQuery.data ? paperStats(statsQuery.data) : null;
  const missingStats = statsQuery.isError ? "Unavailable" : "—";
  const winRate = (s: { count: number; wins: number }) => s.count ? `${((s.wins / s.count) * 100).toFixed(1)}% (${s.count})` : "—";

  const save = async (running: boolean) => {
    const stake = stakeIn ? Number(stakeIn) : Number(s?.stake ?? 10);
    const { error } = await db.rpc("p5_update_settings", { p_running: running, p_stake: stake });
    if (error) return toast.error(error.message);
    toast.success(running ? "5m paper bot on" : "5m paper bot off");
    setStakeIn("");
    qc.invalidateQueries({ queryKey: ["poly5m-bot"] });
  };

  const st = s?.last_status;
  const coachRuns = data?.coach ?? [];
  const active = coachRuns.find((c) => c.status === "active");
  const latest = coachRuns[0];
  const rules = (active?.rules ?? []) as CoachRule[];
  const sc = active?.scores as { unseen: number; asIs: CoachStat; withRules: CoachStat } | undefined;
  const setCoach = async (on: boolean) => {
    const { error } = await db.rpc("p5_set_astra_coach", { p_on: on });
    if (error) return toast.error(error.message);
    toast.success(on ? "Astra coach on" : "Astra coach off");
    qc.invalidateQueries({ queryKey: ["poly5m-bot"] });
  };
  const perDollar = (v: number | null | undefined) => (v == null ? "—" : `$${v.toFixed(2)}`);
  const when = (iso: string) => new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return (
    <section className="border border-border rounded-lg p-3 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold">5m paper bot · Strategy 3 (65% entry · 88¢ TP · 38% rescue) — learns by situation + Astra coach</div>
        <div className="flex items-center gap-2">
          <input
            className="w-16 bg-background border border-border rounded px-1 py-0.5"
            placeholder={`$${Number(s?.stake ?? 10)}`}
            value={stakeIn}
            onChange={(e) => setStakeIn(e.target.value.replace(/[^0-9.]/g, ""))}
          />
          <button onClick={() => save(!s?.running)} className={cn("px-3 py-1 rounded border border-border", s?.running ? "bg-primary text-primary-foreground" : "bg-muted/30")}>
            {s?.running ? "ON (paper)" : "OFF"}
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        <Stat label="All-Time P&L" value={stats ? usd(stats.all.pnl) : missingStats} tone={stats ? stats.all.pnl >= 0 ? "up" : "down" : undefined} />
        <Stat label="All-Time Win Rate" value={stats ? winRate(stats.all) : missingStats} />
        <Stat label="Today P&L" value={stats ? usd(stats.today.pnl) : missingStats} tone={stats ? stats.today.pnl >= 0 ? "up" : "down" : undefined} />
        <Stat label="Today win rate" value={stats ? winRate(stats.today) : missingStats} />
        <Stat label="Our UP now" value={st?.up != null ? `${(st.up * 100).toFixed(1)}%` : "—"} />
        <Stat label="Status" value={st?.status ?? "waiting for first tick"} />
      </div>

      <div className="border border-border rounded p-2 space-y-2" data-testid="astra-coach">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold">Astra coach — Astra 6.3 studies every settled trade and tells the bot which entries to skip</div>
          <div className="flex items-center gap-2">
            <button onClick={() => review.mutate()} disabled={review.isPending} className="px-2 py-1 rounded border border-border bg-muted/30 disabled:opacity-50">{review.isPending ? "Astra is reviewing…" : "Ask Astra to review now"}</button>
            <button onClick={() => setCoach(!s?.astra_coach)} aria-label="Astra coach switch" className={cn("px-3 py-1 rounded border border-border", s?.astra_coach ? "bg-primary text-primary-foreground" : "bg-muted/30")}>{s?.astra_coach ? "Coach ON" : "Coach OFF"}</button>
          </div>
        </div>
        {!active && <div className="text-muted-foreground">No Astra rules are live yet.{latest?.status === "rejected" ? " Astra's last suggestions did not hold up on unseen trades, so none were applied." : latest?.status === "error" ? ` Last review failed: ${latest.error}.` : ""}</div>}
        {active && <>
          <div className="text-muted-foreground">Rules live since {when(active.created_at)}{s?.astra_coach ? "" : " — coach is OFF, so the bot ignores them"}:</div>
          <ul className="space-y-1">{rules.map((r) => <li key={ruleLabel(r)}><span className="font-mono text-destructive">skip {ruleLabel(r)}</span> <span className="text-muted-foreground">— {r.why}</span></li>)}</ul>
          {sc && <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <Stat label="Unseen trades tested" value={String(sc.unseen)} />
            <Stat label="Profit per $1 · bot alone" value={`${perDollar(sc.asIs.pnlPerDollar)} (${sc.asIs.n})`} />
            <Stat label="Profit per $1 · with Astra" value={`${perDollar(sc.withRules.pnlPerDollar)} (${sc.withRules.n})`} tone="up" />
            <Stat label="Win rate · with Astra" value={sc.withRules.winPct == null ? "—" : `${sc.withRules.winPct}%`} />
          </div>}
          {active.summary && <div>{active.summary}</div>}
          {(active.ideas ?? []).length > 0 && <details><summary className="cursor-pointer text-muted-foreground">Astra's other ideas (not applied)</summary><ul className="list-disc pl-4 space-y-1 mt-1">{(active.ideas as string[]).map((i) => <li key={i}>{i}</li>)}</ul></details>}
        </>}
        {latest && latest.id !== active?.id && latest.status !== "pending" && active && <div className="text-muted-foreground">Latest review ({when(latest.created_at)}): {latest.status === "rejected" ? "new suggestions did not hold up on unseen trades; current rules kept." : latest.status === "error" ? `failed (${latest.error}); current rules kept.` : latest.status}</div>}
        <div className="text-[10px] text-muted-foreground">Astra reviews once a day. A rule goes live only if the trades it skips earned less than the bot's average on trades Astra never saw. Each review is billed to your OpenAI account. Astra is never called while the bot is deciding, so entries are not slowed.</div>
      </div>

      <div>
        <div className="font-semibold mb-1">Trade log</div>
        <div className="max-h-56 overflow-auto">
          <table className="w-full font-mono text-[11px]">
            <thead className="text-muted-foreground"><tr><th className="text-left">Window</th><th>Entered (NY)</th><th>Side</th><th>Ct</th><th>Entry</th><th>Exit</th><th>Result</th><th className="text-right">P&L</th></tr></thead>
            <tbody>
              {pos.length === 0 && <tr><td colSpan={8} className="text-muted-foreground py-2">No paper trades yet.</td></tr>}
              {pos.map((p) => (
                <tr key={p.id} className="border-t border-border/40">
                  <td>{new Date(p.window_start).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" })}</td>
                  <td className="text-center">{p.opened_at ? new Date(p.opened_at).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit", second: "2-digit" }) : "—"}</td>
                  <td className={cn("text-center", p.side === "UP" ? "text-primary" : "text-destructive")}>{p.side}</td>
                  <td className="text-center">{p.contracts}</td>
                  <td className="text-center">{Math.round(Number(p.entry_px) * 100)}¢</td>
                  <td className="text-center">{p.exit_kind ?? (p.hedge_contracts ? "hedged" : "open")}</td>
                  <td className="text-center">{p.result ?? "—"}</td>
                  <td className={cn("text-right", Number(p.pnl) >= 0 ? "text-primary" : "text-destructive")}>{p.pnl != null ? usd(Number(p.pnl)) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div>
        <div className="font-semibold mb-1">Situations (traded + shadow, held to settle) — blocked after {MIN_SAMPLES} results if not beating price</div>
        <div className="max-h-64 overflow-auto">
          <table className="w-full font-mono text-[11px]">
            <thead className="text-muted-foreground"><tr><th className="text-left">Situation</th><th>N</th><th>Win%</th><th>Avg px</th><th>$/$1</th><th>State</th></tr></thead>
            <tbody>
              {(data?.sit ?? []).length === 0 && <tr><td colSpan={6} className="text-muted-foreground py-2">Collecting first results…</td></tr>}
              {(data?.sit ?? []).map((r) => {
                const stats = { n: r.n, wins: r.wins, px_sum: Number(r.px_sum), pnl_per_dollar_sum: Number(r.pnl_per_dollar_sum) };
                return (
                  <tr key={r.key} className="border-t border-border/40">
                    <td className="text-left">{r.key}</td>
                    <td className="text-center">{r.n}</td>
                    <td className="text-center">{r.n ? Math.round((r.wins / r.n) * 100) : 0}% <span className="text-muted-foreground">({Math.round(smoothedWinRate(stats) * 100)})</span></td>
                    <td className="text-center">{Math.round((breakEven(stats) - 0.01) * 100)}¢</td>
                    <td className="text-center">{r.n ? (Number(r.pnl_per_dollar_sum) / r.n).toFixed(2) : "—"}</td>
                    <td className={cn("text-center", r.allowed ? "text-primary" : "text-destructive")}>{r.n < MIN_SAMPLES ? "learning" : r.allowed ? "allowed" : "blocked"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
      <div className="text-[10px] text-muted-foreground">Paper only — fills at Polymarket US asks; no real orders. Doesn't affect 15m odds, A/B/C, Model, Study or live engines.</div>
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "up" | "down" }) {
  return (
    <div className="border border-border rounded p-2">
      <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className={cn("font-bold tabular-nums truncate", tone === "up" && "text-primary", tone === "down" && "text-destructive")}>{value}</div>
    </div>
  );
}
