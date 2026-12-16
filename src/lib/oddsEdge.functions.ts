import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { OddsEdge } from "./oddsEdge";
import { loadOddsEdge } from "./oddsEdge.server";

export const getOddsEdge = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ windowSec: z.union([z.literal(300), z.literal(900)]) }).parse(d))
  .handler(async ({ data, context }): Promise<{ ok: boolean; edge: OddsEdge | null }> => {
    const { data: admin, error } = await context.supabase.rpc("is_ops_admin", { _user_id: context.userId });
    if (error || admin !== true) return { ok: false, edge: null };
    try { return { ok: true, edge: await loadOddsEdge(context.supabase, data.windowSec) }; }
    catch (e) { console.error("odds edge", e); return { ok: false, edge: null }; }
  });
