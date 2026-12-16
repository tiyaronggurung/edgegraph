CREATE TABLE public.astra_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  auto_enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, UPDATE ON public.astra_settings TO authenticated;
GRANT ALL ON public.astra_settings TO service_role;
ALTER TABLE public.astra_settings ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read astra settings" ON public.astra_settings FOR SELECT TO authenticated USING (public.is_ops_admin(auth.uid()));
CREATE POLICY "Admins update astra settings" ON public.astra_settings FOR UPDATE TO authenticated USING (public.is_ops_admin(auth.uid())) WITH CHECK (public.is_ops_admin(auth.uid()));
INSERT INTO public.astra_settings (id, auto_enabled) VALUES (1, false);

CREATE TABLE public.astra_predictions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  window_sec integer NOT NULL CHECK (window_sec IN (300, 900)),
  window_start timestamptz NOT NULL,
  captured_at timestamptz NOT NULL DEFAULT now(),
  seconds_left integer,
  spot numeric,
  strike numeric,
  our_up numeric,
  market_up numeric,
  bias text CHECK (bias IN ('UP', 'DOWN', 'WAIT')),
  reason text,
  risk text,
  error text,
  inputs jsonb,
  model text,
  result text CHECK (result IN ('UP', 'DOWN')),
  close_spot numeric,
  was_correct boolean,
  settled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (window_sec, window_start)
);
CREATE INDEX astra_predictions_recent_idx ON public.astra_predictions (window_sec, window_start DESC);
CREATE INDEX astra_predictions_unsettled_idx ON public.astra_predictions (window_start) WHERE settled_at IS NULL;
GRANT SELECT ON public.astra_predictions TO authenticated;
GRANT ALL ON public.astra_predictions TO service_role;
ALTER TABLE public.astra_predictions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Admins read astra predictions" ON public.astra_predictions FOR SELECT TO authenticated USING (public.is_ops_admin(auth.uid()));

CREATE VIEW public.astra_accuracy WITH (security_invoker = true) AS
SELECT
  window_sec,
  count(*) FILTER (WHERE bias IS NOT NULL) AS total,
  count(*) FILTER (WHERE bias = 'WAIT') AS waits,
  count(*) FILTER (WHERE was_correct IS NOT NULL) AS settled,
  count(*) FILTER (WHERE was_correct) AS correct,
  count(*) FILTER (WHERE was_correct IS NOT NULL AND window_start >= now() - interval '24 hours') AS settled_24h,
  count(*) FILTER (WHERE was_correct AND window_start >= now() - interval '24 hours') AS correct_24h,
  count(*) FILTER (WHERE was_correct IS NOT NULL AND window_start >= now() - interval '7 days') AS settled_7d,
  count(*) FILTER (WHERE was_correct AND window_start >= now() - interval '7 days') AS correct_7d
FROM public.astra_predictions
GROUP BY window_sec;
GRANT SELECT ON public.astra_accuracy TO authenticated;
GRANT ALL ON public.astra_accuracy TO service_role;