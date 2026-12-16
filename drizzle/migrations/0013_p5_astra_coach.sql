CREATE TABLE public.p5_astra_coach (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending',
  summary text,
  rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  ideas jsonb NOT NULL DEFAULT '[]'::jsonb,
  scores jsonb,
  error text,
  model text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX p5_astra_coach_status_idx ON public.p5_astra_coach (status, id DESC);
GRANT SELECT ON public.p5_astra_coach TO authenticated;
GRANT ALL ON public.p5_astra_coach TO service_role;
ALTER TABLE public.p5_astra_coach ENABLE ROW LEVEL SECURITY;
CREATE POLICY "p5 astra coach admin read" ON public.p5_astra_coach FOR SELECT TO authenticated
  USING ((select public.is_ops_admin((select auth.uid()))));

ALTER TABLE public.p5_settings ADD COLUMN IF NOT EXISTS astra_coach boolean NOT NULL DEFAULT true;
ALTER TABLE public.p5_windows ADD COLUMN IF NOT EXISTS blocked_by text;

CREATE OR REPLACE FUNCTION public.p5_set_astra_coach(p_on boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT is_ops_admin(auth.uid()) THEN RAISE EXCEPTION 'admin only'; END IF;
  UPDATE p5_settings SET astra_coach = p_on, updated_at = now() WHERE id = 1;
END $$;
REVOKE EXECUTE ON FUNCTION public.p5_set_astra_coach(boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.p5_set_astra_coach(boolean) TO authenticated, service_role;