import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { BrainCircuit, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { analyzeBtcWithAstra } from "@/lib/astraBtc.functions";
import { snapshotIsCurrent, verdictIsCurrent, type AstraResult, type AstraSnapshot } from "@/lib/astraBtc";
import { usePlan } from "@/hooks/usePlan";
import { useLiveCompositeSpot } from "@/hooks/useLiveCompositeSpot";
import type { BtcMarket } from "@/lib/cryptoBtc.functions";

export function AstraMarketPanel({ markets }: { markets: BtcMarket[] }) {
  const { isAdmin } = usePlan();
  const live = useLiveCompositeSpot();
  const now = Date.now();
  const windowStart = Math.floor(now / 900_000) * 900_000;
  const market = markets.find(m => m.closeTime != null && Date.parse(m.closeTime) === windowStart + 900_000);
  const spot = live.targetSpot ?? live.spot;
  return <AstraBtcPanel isAdmin={isAdmin} snapshot={market && spot != null && market.strike > 0 ? {
    windowSec: 900, windowStart, capturedAt: live.lastTickMs ?? 0, spot, strike: market.strike,
    ourUp: market.modelYesProb, marketUp: market.yesPrice, volumeIn: null, volumeOut: null, flowImbalance: null, rsi: null,
  } : null} />;
}

export function AstraBtcPanel({ snapshot, isAdmin }: { snapshot: AstraSnapshot | null; isAdmin: boolean }) {
  const analyze = useServerFn(analyzeBtcWithAstra);
  const [result, setResult] = useState<AstraResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [lastRequest, setLastRequest] = useState(0);
  if (!isAdmin) return null;
  const now = Date.now();
  const current = result?.ok && verdictIsCurrent(result.snapshot, now);
  const cooling = now - lastRequest < 60_000;
  const fresh = snapshot != null && snapshotIsCurrent(snapshot, now);
  async function run() {
    if (!snapshot || !snapshotIsCurrent(snapshot, Date.now()) || busy || cooling) return;
    setBusy(true);
    setLastRequest(Date.now());
    try { setResult(await analyze({ data: snapshot })); }
    catch { setResult({ ok: false, error: "Analysis unavailable. Refresh your session and try again." }); }
    finally { setBusy(false); }
  }
  return <section aria-label="Astra BTC analysis" className="border-t border-border py-4 space-y-3 text-xs">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2"><BrainCircuit className="h-4 w-4 text-primary" /><h2 className="font-semibold">GPT-6.3 Astra · BTC {snapshot?.windowSec === 300 ? "5m" : "15m"}</h2><span className="text-muted-foreground">Experimental · read-only</span></div>
      <Button variant="outline" size="sm" disabled={!fresh || busy || cooling} onClick={run}>
        {busy ? <Loader2 className="animate-spin" /> : <BrainCircuit />}{busy ? "Analyzing…" : cooling ? "Wait 60s" : "Analyze BTC"}
      </Button>
    </div>
    {!snapshot && <p className="text-muted-foreground">Waiting for current BTC spot and strike.</p>}
    {snapshot && !fresh && <p className="text-muted-foreground">Waiting for a fresh BTC price tick.</p>}
    {result?.ok && <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-3"><strong className={current ? result.verdict.bias === "UP" ? "text-primary" : result.verdict.bias === "DOWN" ? "text-destructive" : "text-foreground" : "text-muted-foreground"}>{current ? result.verdict.bias : `Expired · ${result.verdict.bias}`}</strong><span className="text-muted-foreground">Snapshot {new Date(result.snapshot.capturedAt).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour12: false })} NY · BTC ${result.snapshot.spot.toFixed(2)} · strike ${result.snapshot.strike.toFixed(2)}</span></div>
      <p className="break-words">{result.verdict.reason}</p><p className="text-muted-foreground break-words">Risk: {result.verdict.risk}</p>
    </div>}
    {result && !result.ok && <p role="alert" className="text-destructive">{result.error}</p>}
    <p className="text-muted-foreground">Billed to your OpenAI account per analysis. No automatic refresh. Not a proven trading edge.</p>
  </section>;
}
