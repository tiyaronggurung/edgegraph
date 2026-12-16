// Reads the saved odds lines (ours + venue) for recent settled windows and scores them. Read-only.
import { summarizeOddsEdge, type EdgePoint, type EdgeWindow, type OddsEdge } from "./oddsEdge";

export async function loadOddsEdge(sb: any, windowSec: 300 | 900, limit = 200): Promise<OddsEdge> {
  const five = windowSec === 300;
  const col = five ? "poly_points" : "market_points";
  const { data, error } = await sb.from(five ? "live_odds_windows_5m" : "live_odds_windows")
    .select(`points,${col},result`).in("result", ["UP", "DOWN"]).neq(col, "[]")
    .order("window_start", { ascending: false }).limit(limit);
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as Record<string, unknown>[]).map((r): EdgeWindow => ({
    ours: (r["points"] ?? []) as EdgePoint[], market: (r[col] ?? []) as EdgePoint[], result: r["result"] as "UP" | "DOWN",
  }));
  return summarizeOddsEdge(rows);
}
