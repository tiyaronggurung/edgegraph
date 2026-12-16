// pg_cron driver (every minute) for Astra's automatic 5m/15m BTC calls and their settlement.
// Advisory only; paid OpenAI calls happen only while astra_settings.auto_enabled is true, once per window.
import { createFileRoute } from "@tanstack/react-router";
import { verifyCronRequest } from "@/lib/cronAuth";

async function handler(request: Request) {
  const authErr = await verifyCronRequest(request);
  if (authErr) return authErr;
  try {
    const { runAstraAutoTick } = await import("@/lib/astraAuto.server");
    return Response.json({ ok: true, ...(await runAstraAutoTick()) });
  } catch (e) {
    return Response.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export const Route = createFileRoute("/api/public/hooks/astra-predict-tick")({
  server: { handlers: { POST: ({ request }) => handler(request) } },
});
