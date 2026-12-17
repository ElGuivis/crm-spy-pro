-- Reforma da Matriz RFM (17/12/2026), parte 1: estrutura (só acrescenta; nada existente muda de significado).
-- Parte 2 (funções: métricas por cliente, visão geral, salvar régua, públicos) vem em 20261217000002.

-- 1) Régua por integração (janela e limites de R, F e M) + a régua efetiva usada no último cálculo
CREATE TABLE IF NOT EXISTS public.rfm_settings (
  integration_id   uuid PRIMARY KEY REFERENCES public.integrations(id) ON DELETE CASCADE,
  tenant_id        uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  window_months    smallint NOT NULL DEFAULT 24 CHECK (window_months IN (12, 24, 36)),
  recency_mode     text NOT NULL DEFAULT 'auto' CHECK (recency_mode IN ('auto', 'rapido', 'medio', 'longo', 'custom')),
  recency_custom   integer[] CHECK (recency_custom IS NULL OR cardinality(recency_custom) = 4),
  frequency_custom integer[] CHECK (frequency_custom IS NULL OR cardinality(frequency_custom) = 4),
  monetary_mode    text NOT NULL DEFAULT 'auto' CHECK (monetary_mode IN ('auto', 'custom')),
  monetary_custom  numeric[] CHECK (monetary_custom IS NULL OR cardinality(monetary_custom) = 4),
  -- régua efetiva do último cálculo (formato RFMEffective de src/lib/rfm/types.ts)
  effective        jsonb,
  -- sobe quando a regra muda; o cálculo compara com effective->rules_version para não contar troca de régua como movimento
  rules_version    integer NOT NULL DEFAULT 2,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by       uuid
);

CREATE INDEX IF NOT EXISTS idx_rfm_settings_tenant ON public.rfm_settings (tenant_id);

ALTER TABLE public.rfm_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rfm_settings_select ON public.rfm_settings;
CREATE POLICY rfm_settings_select ON public.rfm_settings
  FOR SELECT TO authenticated
  USING (tenant_id = (SELECT public.get_user_tenant_id(auth.uid())));

DROP POLICY IF EXISTS rfm_settings_service ON public.rfm_settings;
CREATE POLICY rfm_settings_service ON public.rfm_settings
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- escrita só pela função save_rfm_settings (parte 2), que confere se é dono/admin
REVOKE ALL ON public.rfm_settings FROM anon, authenticated;
GRANT SELECT ON public.rfm_settings TO authenticated;
GRANT ALL ON public.rfm_settings TO service_role;

-- 2) Colunas novas da situação atual de cada cliente
--    orders_count / revenue_total continuam = histórico inteiro (outras telas usam).
ALTER TABLE public.customer_rfm_snapshots
  ADD COLUMN IF NOT EXISTS in_window boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS orders_in_window integer,
  ADD COLUMN IF NOT EXISTS revenue_in_window numeric,
  ADD COLUMN IF NOT EXISTS coupon_orders_in_window integer,
  ADD COLUMN IF NOT EXISTS priority_group text;

ALTER TABLE public.customer_rfm_snapshots
  DROP CONSTRAINT IF EXISTS customer_rfm_snapshots_priority_group_check;
ALTER TABLE public.customer_rfm_snapshots
  ADD CONSTRAINT customer_rfm_snapshots_priority_group_check
  CHECK (priority_group IS NULL OR priority_group IN ('proteger', 'recuperar', 'desenvolver', 'reativar'));

-- lista de clientes da tela: filtra por base ativa/histórica e grupo/segmento, ordena por gasto
CREATE INDEX IF NOT EXISTS idx_rfm_snap_window_group
  ON public.customer_rfm_snapshots (integration_id, in_window, priority_group, revenue_total DESC);

-- 3) Movimento: subiu (comprou) ou caiu (o tempo passou)
ALTER TABLE public.rfm_segment_changes
  ADD COLUMN IF NOT EXISTS direction text;
ALTER TABLE public.rfm_segment_changes
  DROP CONSTRAINT IF EXISTS rfm_segment_changes_direction_check;
ALTER TABLE public.rfm_segment_changes
  ADD CONSTRAINT rfm_segment_changes_direction_check
  CHECK (direction IS NULL OR direction IN ('up', 'down'));

-- 4) O cálculo diário não chamava o Bling: a integração é type 'bling' e o filtro esperava 'bling_v3'
CREATE OR REPLACE FUNCTION public.trigger_rfm_calculations()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_base_url TEXT := public.functions_base_url() || '/functions/v1/rfm-calculator';
  v_headers  JSONB := public.get_internal_headers();
  v_int      RECORD;
  v_count    INT := 0;
BEGIN
  FOR v_int IN
    SELECT id,
           CASE WHEN type IN ('bling', 'bling_v3') THEN 'bling' ELSE 'loja_integrada' END AS source_type
    FROM integrations
    WHERE type IN ('loja_integrada', 'bling', 'bling_v3')
      AND status = 'connected'
  LOOP
    PERFORM net.http_post(
      url     := v_base_url,
      headers := v_headers,
      body    := jsonb_build_object(
                   'integration_id', v_int.id,
                   'source_type',    v_int.source_type
                 ),
      timeout_milliseconds := 90000
    );
    v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object('dispatched', v_count);
END;
$function$;
