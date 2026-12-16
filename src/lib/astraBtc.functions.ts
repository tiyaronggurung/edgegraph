import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { astraSnapshotSchema, type AstraResult } from "./astraBtc";

export const analyzeBtcWithAstra = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => astraSnapshotSchema.parse(input))
  .handler(async ({ data, context }): Promise<AstraResult> => {
    const { data: admin, error } = await context.supabase.rpc("is_ops_admin", { _user_id: context.userId });
    if (error || admin !== true) return { ok: false, error: "Astra analysis is available to the account administrator only." };
    const key = process.env['OPENAI_API_KEY'];
    if (!key) return { ok: false, error: "Add your OpenAI key to enable Astra analysis." };
    const { analyzeSnapshot } = await import("./astraBtc.server");
    return analyzeSnapshot(data, context.userId, key);
  });
