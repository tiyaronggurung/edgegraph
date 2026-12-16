import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Admin asks Astra for a fresh review of the 5m bot now. */
export const runAstraCoachNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ ok: boolean; status: string; error?: string }> => {
    const { data: admin, error } = await context.supabase.rpc("is_ops_admin", { _user_id: context.userId });
    if (error || admin !== true) return { ok: false, status: "error", error: "Administrator only." };
    const [{ supabaseAdmin }, { runAstraCoach }] = await Promise.all([import("@/integrations/supabase/client.server"), import("./coach.server")]);
    const r = await runAstraCoach(supabaseAdmin, `manual-${Date.now()}`);
    return { ok: r.status !== "error", ...r };
  });
