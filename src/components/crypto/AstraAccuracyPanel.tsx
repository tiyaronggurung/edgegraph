// Astra's recorded 5m/15m BTC calls and how they settled. Read-only display; never feeds odds or trading.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BrainCircuit } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Switch } from "@/components/ui/switch";
import { usePlan } from "@/hooks/usePlan";
import { astraYardstick, winRate, type AstraWindowSec } from "@/lib/astraAuto";
import { EDGE_MIN_WINDOWS } from "@/lib/oddsEdge";
import { getOddsEdge } from "@/lib/oddsEdge.functions";

const pct = (n: number | null) => (n == null ? "—" : `${(n * 100).toFixed(1)}%`);
const nyTime = (isoStr: string) => new Date(isoStr).toLocaleString("en-US", { timeZone: "America/New_York", year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
const shown = (b: string | null) => (b === "WAIT" ? "NEUTRAL" : b);
const biasClass = (b: string | null) => b === "UP" ? "text-primary" : b === "DOWN" ? "text-destructive" : "text-muted-foreground";

async function loadAstra(frames: AstraWindowSec[]) {
  const [settings, stats, ...both] = await Promise.all([
    supabase.from("astra_settings").select("auto_enabled").eq("id", 1).maybeSingle(),
    supabase.from("astra_accuracy").select("*"),
    ...frames.map((ws) => supabase.from("astra_predictions")
      .select("id,window_start,bias,reason,risk,error,spot,strike,result,was_correct")
      .eq("window_sec", ws).order("window_start", { ascending: false }).limit(1000)),
    // Narrow read of every settled call, for the "Astra vs price side" yardstick.
    ...frames.map((ws) => supabase.from("astra_predictions")
      .select("bias,spot,strike,result")
      .eq("window_sec", ws).not("result", "is", null).order("window_start", { ascending: false }).limit(1000)),
  ]);
  const recent = both.slice(0, frames.length);
  const all = both.slice(frames.length);
  const failed = [settings, stats, ...both].find((r) => r.error);
  if (failed?.error) throw new Error(failed.error.message);
  return {
    auto: settings.data?.auto_enabled === true,
    stats: stats.data ?? [],
    recent: frames.map((ws, i) => ({ ws, rows: (recent[i]?.data ?? []) as any[], yard: astraYardstick((all[i]?.data ?? []) as any[]) })),
  };
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return <div className="px-3 py-2"><div className="text-[10px] uppercase tracking-wider text-muted-foreground">{label}</div><div className="text-sm font-semibold tabular-nums">{value}</div>{sub && <div className="text-[10px] text-muted-foreground tabular-nums">{sub}</div>}</div>;
}

/** Our own odds line scored against the venue's price line on settled windows: who showed the winner first, who was closer. */
function OddsEdgeBlock({ ws }: { ws: AstraWindowSec }) {
  const q = useQuery({ queryKey: ["odds-edge", ws], queryFn: () => getOddsEdge({ data: { windowSec: ws } }), refetchInterval: 300_000, staleTime: 120_000 });
  const venue = ws === 300 ? "Polymarket" : "Kalshi";
  const e = q.data?.edge;
  const share = (n: number, of: number) => (of > 0 ? `${Math.round((n / of) * 100)}%` : "—");
  return <div className="border-t border-border" data-testid={`odds-edge-${ws}`}>
    <div className="px-4 pt-2 text-[10px] uppercase tracking-wider text-muted-foreground">Our odds vs {venue} — are we faster and better?</div>
    {!q.data ? <p className="px-4 py-2 text-muted-foreground">{q.isError ? "Comparison could not be loaded." : "Loading comparison…"}</p>
      : !e || e.windows < EDGE_MIN_WINDOWS ? <p className="px-4 py-2 text-muted-foreground">Collecting: {e?.windows ?? 0} of {EDGE_MIN_WINDOWS} finished windows with both lines saved. {ws === 900 && "Kalshi's price line started saving today."}</p>
      : <>
        <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-border mt-1 border-t border-border">
          <Stat label="Showed winner first" value={`Ours ${share(e.oursFirst, e.windows)}`} sub={`${venue} ${share(e.marketFirst, e.windows)} · same time ${share(e.sameTime, e.windows)}`} />
          <Stat label="Median head start" value={e.medianLeadSec == null ? "—" : `${e.medianLeadSec > 0 ? "+" : ""}${Math.round(e.medianLeadSec)}s`} sub={e.medianLeadSec == null ? "" : e.medianLeadSec > 0 ? "ours earlier" : e.medianLeadSec < 0 ? `${venue} earlier` : "no lead"} />
          <Stat label="Miss score (lower wins)" value={`Ours ${e.brierOurs?.toFixed(3) ?? "—"}`} sub={`${venue} ${e.brierMarket?.toFixed(3) ?? "—"}`} />
          <Stat label="When we disagreed" value={`Ours right ${share(e.disagreeOursRight, e.disagreeWindows)}`} sub={`${e.disagreeWindows} windows`} />
        </div>
        <p className="px-4 py-2 text-muted-foreground border-t border-border">Last {e.windows} finished windows. Fake-outs (65%+ on the losing side): ours {share(e.fakeOutsOurs, e.windows)} · {venue} {share(e.fakeOutsMarket, e.windows)}. "First" means reaching 60%+ on the winner and holding it to the close.</p>
      </>}
  </div>;
}

export function AstraAccuracyPanel({ windowSec }: { windowSec?: AstraWindowSec }) {
  const { isAdmin } = usePlan();
  const qc = useQueryClient();
  const frames: AstraWindowSec[] = windowSec ? [windowSec] : [300, 900];
  const key = ["astra-accuracy", windowSec ?? "all"];
  const q = useQuery({ queryKey: key, queryFn: () => loadAstra(frames), enabled: isAdmin, refetchInterval: 30_000 });
  const toggle = useMutation({
    mutationFn: async (on: boolean) => {
      const { error } = await supabase.from("astra_settings").update({ auto_enabled: on, updated_at: new Date().toISOString() }).eq("id", 1);
      if (error) throw new Error(error.message);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["astra-accuracy"] }),
  });
  if (!isAdmin) return null;
  const d = q.data;
  return <section aria-label="Astra accuracy" className="border border-border rounded-lg bg-card text-xs">
    <div className="px-4 py-2 border-b border-border flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2 min-w-0"><BrainCircuit className="h-4 w-4 text-primary shrink-0" /><h2 className="text-sm uppercase tracking-wider text-muted-foreground">Astra 6.3 accuracy (every call — bet or not)</h2></div>
      <label className="flex items-center gap-2 text-muted-foreground">
        Auto call every window
        <Switch aria-label="Astra automatic calls" checked={d?.auto ?? false} disabled={!d || toggle.isPending} onCheckedChange={(on) => toggle.mutate(on)} />
        <span className={d?.auto ? "text-primary font-semibold" : ""}>{d?.auto ? "ON" : "OFF"}</span>
      </label>
    </div>
    {q.isError && <p role="alert" className="p-4 text-destructive">Astra results could not be loaded.</p>}
    {toggle.isError && <p role="alert" className="px-4 pt-2 text-destructive">The switch could not be changed.</p>}
    {d && d.recent.map(({ ws, rows, yard }) => {
      const s = d.stats.find((x) => x.window_sec === ws);
      const settled = s?.settled ?? 0, correct = s?.correct ?? 0;
      const dur = ws * 1000;
      const current = rows.find((r) => Date.parse(r.window_start) === Math.floor(Date.now() / dur) * dur);
      return <div key={ws} className="border-b border-border last:border-b-0">
        <div className="px-4 pt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <strong>BTC {ws === 300 ? "5m" : "15m"}</strong>
          {current?.bias
            ? <span>This window: <strong className={biasClass(current.bias)}>{shown(current.bias)}</strong> <span className="text-muted-foreground">· BTC ${Number(current.spot).toFixed(2)} vs strike ${Number(current.strike).toFixed(2)}</span></span>
            : <span className="text-muted-foreground">{current?.error ? `This window: no call (${current.error})` : d.auto ? "This window: waiting for Astra's call" : "Automatic calls are off"}</span>}
        </div>
        {current?.reason && <p className="px-4 pt-1 break-words">{current.reason}{current.risk && <span className="text-muted-foreground"> Risk: {current.risk}</span>}</p>}
        <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-border mt-2 border-t border-border">
          <Stat label="Win rate (all)" value={pct(winRate(correct, settled))} sub={`${correct} / ${settled} settled`} />
          <Stat label="Win rate (24h)" value={pct(winRate(s?.correct_24h ?? 0, s?.settled_24h ?? 0))} sub={`${s?.correct_24h ?? 0} / ${s?.settled_24h ?? 0}`} />
          <Stat label="Win rate (7d)" value={pct(winRate(s?.correct_7d ?? 0, s?.settled_7d ?? 0))} sub={`${s?.correct_7d ?? 0} / ${s?.settled_7d ?? 0}`} />
          <Stat label="Calls" value={String(s?.total ?? 0)} sub={`${s?.waits ?? 0} NEUTRAL (not scored)`} />
        </div>
        <p className="px-4 py-2 border-t border-border" data-testid={`astra-yardstick-${ws}`}>
          <strong>Astra vs just betting the side the price is on:</strong>{" "}
          {yard.astraCalls === 0 ? <span className="text-muted-foreground">no settled calls yet.</span> : <>
            Astra {yard.astraRight} / {yard.astraCalls} ({pct(winRate(yard.astraRight, yard.astraCalls))}) · price side {yard.priceRight} / {yard.settled} ({pct(winRate(yard.priceRight, yard.settled))}).{" "}
            <span className="text-muted-foreground">Astra picked the same side as the price in {yard.sameAsPrice} of {yard.astraCalls} calls. Neutral {yard.neutral}{yard.neutral > 0 && ` — the price side still won ${yard.neutralPriceHeld} of them`}. Astra is only worth paying for if it beats the price side.</span>
          </>}
        </p>
        <p className="px-4 py-2 border-t border-border text-muted-foreground">Latest {rows.length} calls · up to 1,000 per timeframe · newest first · times in New York</p>
        {rows.length > 0 && <div role="region" aria-label={`Astra ${ws === 300 ? "5m" : "15m"} call history`} tabIndex={0} className="max-h-96 overflow-auto overscroll-contain border-t border-border focus-visible:outline-2 focus-visible:outline-ring" data-testid={`astra-history-${ws}`}>
          <table className="w-full text-left tabular-nums">
            <thead className="sticky top-0 z-10 bg-card text-[10px] uppercase tracking-wider text-muted-foreground"><tr><th className="px-3 py-1">Window (NY)</th><th className="px-3 py-1">Astra</th><th className="px-3 py-1">Result</th><th className="px-3 py-1">Right?</th><th className="px-3 py-1">Why</th></tr></thead>
            <tbody>{rows.map((r) => <tr key={r.id} className="border-t border-border/50">
              <td className="px-3 py-1 whitespace-nowrap">{nyTime(r.window_start)}</td>
              <td className={`px-3 py-1 font-semibold ${biasClass(r.bias)}`}>{shown(r.bias) ?? "—"}</td>
              <td className={`px-3 py-1 ${biasClass(r.result)}`}>{r.result ?? "open"}</td>
              <td className="px-3 py-1">{r.was_correct == null ? "—" : r.was_correct ? <span className="text-primary font-semibold">WIN</span> : <span className="text-destructive font-semibold">LOSS</span>}</td>
              <td className="px-3 py-1 max-w-[28rem] truncate text-muted-foreground" title={r.reason ?? r.error ?? ""}>{r.reason ?? r.error ?? ""}</td>
            </tr>)}</tbody>
          </table>
        </div>}
        <OddsEdgeBlock ws={ws} />
      </div>;
    })}
    <p className="px-4 py-2 text-muted-foreground border-t border-border">Astra reads BTC 1m candles, TA v2, trendlines, volume in/out and our own odds with their measured record against the venue, then judges once per window whether the current lead will hold: UP, DOWN, or NEUTRAL when the data does not back the move. Each call is billed to your OpenAI account. Opinion only — it does not change odds or place trades.</p>
  </section>;
}
