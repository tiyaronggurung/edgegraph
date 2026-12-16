// pg_cron driver (every minute) for Astra's automatic 5m/15m BTC calls and their settlement.
// Advisory only; paid OpenAI calls happen only while astra_settings.auto_enabled is true, once per window.
import { createFileRoute } from "@tanstack/react-router";
import { verifyCronRequest } from "@/lib/cronAuth";

async function handler(request: Request) {
  const authErr = await verifyCronRequest(request);
  if (authErr) return authErr;
  try {
    const { runAstraAutoTick } = await import("@/lib/astraAuto.server");
    const tick = await runAstraAutoTick();
    // Once a day, Astra also reviews the 5m bot's trades (no-op when today's review exists or the coach is off).
    const [{ supabaseAdmin }, { maybeDailyAstraCoach }] = await Promise.all([import("@/integrations/supabase/client.server"), import("@/lib/poly5mBot/coach.server")]);
    const coach = await maybeDailyAstraCoach(supabaseAdmin).catch(() => null);
    return Response.json({ ok: true, ...tick, coach });
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export const Route = createFileRoute("/api/public/hooks/astra-predict-tick")({
  server: { handlers: { POST: ({ request }) => handler(request) } },
});
