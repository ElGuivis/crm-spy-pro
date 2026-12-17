-- =====================================================================================
-- Matriz RFM x Lucro real (17/12/2026, pedido do usuário: "cruza a matriz RFM com o lucro real")
--
-- Lucro de cada cliente na janela = soma do lucro dos pedidos dele pela MESMA regra da aba Lucro real
-- (`profit_order_lines`: receita - custo dos produtos - taxa de pagamento - frete - comissão - imposto -
-- embalagem; sem custos fixos = margem de contribuição). Calculado 1x por dia pelo rfm-calculator.
--
-- Só dono/admin vê lucro (igual à aba Lucro real): fica numa tabela à parte (`customer_rfm_profit`) com RLS de
-- admin; `get_rfm_overview` só preenche os campos de lucro para admin; a lista de clientes lê a view
-- `customer_rfm_clients` (security_invoker: para quem não é admin o lucro vem null).
-- =====================================================================================

-- 1) Lucro por cliente (situação atual, 1 linha por cliente da matriz)
CREATE TABLE IF NOT EXISTS public.customer_rfm_profit (
  integration_id uuid NOT NULL REFERENCES public.integrations(id) ON DELETE CASCADE,
  customer_id text NOT NULL,
  tenant_id uuid NOT NULL,
  profit_in_window numeric(14,2) NOT NULL DEFAULT 0,
  -- pedidos da janela com algum item sem custo cadastrado (o lucro deles sai maior que o real)
  orders_missing_cost integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (integration_id, customer_id)
);

ALTER TABLE public.customer_rfm_profit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_rfm_profit FROM anon, authenticated;
GRANT SELECT ON public.customer_rfm_profit TO authenticated;
GRANT ALL ON public.customer_rfm_profit TO service_role;

DROP POLICY IF EXISTS rfm_profit_admin_select ON public.customer_rfm_profit;
CREATE POLICY rfm_profit_admin_select ON public.customer_rfm_profit
  FOR SELECT TO authenticated
  USING (
    tenant_id = (SELECT public.get_user_tenant_id((SELECT auth.uid())))
    AND (SELECT public.is_tenant_admin((SELECT auth.uid()), public.get_user_tenant_id((SELECT auth.uid()))))
  );
DROP POLICY IF EXISTS rfm_profit_service ON public.customer_rfm_profit;
CREATE POLICY rfm_profit_service ON public.customer_rfm_profit
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 2) Lista de clientes da matriz com o lucro (null para quem não é admin: a RLS da tabela de lucro vale aqui)
CREATE OR REPLACE VIEW public.customer_rfm_clients
WITH (security_invoker = true) AS
SELECT s.*, p.profit_in_window, p.orders_missing_cost
FROM public.customer_rfm_snapshots s
LEFT JOIN public.customer_rfm_profit p ON p.integration_id = s.integration_id AND p.customer_id = s.customer_id;

REVOKE ALL ON public.customer_rfm_clients FROM anon, authenticated;
GRANT SELECT ON public.customer_rfm_clients TO authenticated, service_role;

-- 3) Lucro por cliente para o rfm-calculator (só service_role). Mesmo cliente de rfm_customer_metrics:
--    LI = customer_id (ou li_<id da loja>); Bling = cliente_id. Devolve jsonb (sem limite de 1.000 linhas).
CREATE OR REPLACE FUNCTION public.rfm_profit_metrics(p_integration_id uuid, p_window_start timestamptz)
RETURNS jsonb
LANGUAGE sql STABLE
SET search_path TO 'public'
SET "TimeZone" TO 'America/Sao_Paulo'
AS $$
  WITH it AS (
    SELECT i.tenant_id FROM public.integrations i WHERE i.id = p_integration_id
  ), pl AS (
    SELECT l.source, l.order_id, l.profit, l.items_without_cost
    FROM it CROSS JOIN LATERAL public.profit_order_lines(it.tenant_id, p_window_start, now() + interval '1 day') l
  ), lines AS (
    SELECT coalesce(lo.customer_id::text,
                    CASE WHEN (lo.raw_json->'cliente'->>'id') ~ '^[0-9]+(\.[0-9]+)?$'
                         THEN 'li_' || round((lo.raw_json->'cliente'->>'id')::numeric)::text END) AS cid,
           pl.profit, pl.items_without_cost
    FROM pl JOIN public.li_orders lo ON lo.id = pl.order_id
    WHERE pl.source = 'li' AND lo.integration_id = p_integration_id
    UNION ALL
    SELECT bo.cliente_id::text, pl.profit, pl.items_without_cost
    FROM pl JOIN public.bling_orders bo ON bo.id = pl.order_id
    WHERE pl.source = 'bling' AND bo.integration_id = p_integration_id AND bo.cliente_id IS NOT NULL
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('customer_id', g.cid, 'profit', g.profit, 'missing', g.missing)), '[]'::jsonb)
  FROM (
    SELECT lines.cid, round(sum(lines.profit), 2) AS profit,
           (count(*) FILTER (WHERE lines.items_without_cost > 0))::int AS missing
    FROM lines WHERE lines.cid IS NOT NULL
    GROUP BY lines.cid
  ) g;
$$;

REVOKE ALL ON FUNCTION public.rfm_profit_metrics(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rfm_profit_metrics(uuid, timestamptz) TO service_role;

-- 4) Visão geral com lucro (grupos, segmentos, células e resumo); campos de lucro null para quem não é admin.
--    Igual à versão de 20261217000002 fora isso.
CREATE OR REPLACE FUNCTION public.get_rfm_overview(p_integration_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public'
SET "TimeZone" TO 'America/Sao_Paulo'
AS $$
DECLARE
  v_tenant uuid;
  v_set public.rfm_settings%ROWTYPE;
  v_has_set boolean;
  v_eff jsonb;
  v_ref date;
  v_window int;
  v_wstart date;
  v_settings jsonb;
  v_result jsonb;
  v_admin boolean;
  v_fees boolean;
  v_tax boolean;
BEGIN
  SELECT i.tenant_id INTO v_tenant FROM public.integrations i WHERE i.id = p_integration_id;
  IF v_tenant IS NULL OR NOT public.caller_has_tenant(v_tenant) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- lucro só para dono/admin (mesma regra da aba Lucro real); para os outros os campos de lucro vêm null
  v_admin := public.caller_is_trusted() OR public.is_tenant_admin(auth.uid(), v_tenant);
  IF v_admin THEN
    v_fees := EXISTS (SELECT 1 FROM public.profit_payment_fees pf WHERE pf.tenant_id = v_tenant)
           OR EXISTS (SELECT 1 FROM public.bling_formas_pagamento bf
                      WHERE bf.integration_id = p_integration_id AND (coalesce(bf.taxa_aliquota, 0) > 0 OR coalesce(bf.taxa_valor, 0) > 0));
    v_tax := coalesce((SELECT ps.tax_percent > 0 FROM public.profit_settings ps WHERE ps.tenant_id = v_tenant), false);
  END IF;

  SELECT * INTO v_set FROM public.rfm_settings rs WHERE rs.integration_id = p_integration_id;
  v_has_set := FOUND;
  v_eff := CASE WHEN v_has_set THEN v_set.effective END;
  v_window := coalesce(CASE WHEN v_has_set THEN v_set.window_months END, 24);

  SELECT max(s.reference_date) INTO v_ref FROM public.customer_rfm_snapshots s WHERE s.integration_id = p_integration_id;

  -- janela usada no último cálculo (gravada pelo rfm-calculator); sem ela, a da régua salva
  v_wstart := coalesce(
    nullif(v_eff->>'window_start', '')::date,
    (coalesce(v_ref, current_date) - make_interval(months => coalesce((v_eff->>'window_months')::int, v_window)))::date
  );

  v_settings := jsonb_build_object(
    'window_months',    v_window,
    'recency_mode',     coalesce(CASE WHEN v_has_set THEN v_set.recency_mode END, 'auto'),
    'recency_custom',   CASE WHEN v_has_set THEN to_jsonb(v_set.recency_custom) END,
    'frequency_custom', CASE WHEN v_has_set THEN to_jsonb(v_set.frequency_custom) END,
    'monetary_mode',    coalesce(CASE WHEN v_has_set THEN v_set.monetary_mode END, 'auto'),
    'monetary_custom',  CASE WHEN v_has_set THEN to_jsonb(v_set.monetary_custom) END
  );

  WITH cat(name, grp, rank) AS (
    VALUES ('Campeões', 'proteger', 1), ('Fiéis', 'proteger', 2), ('Potenciais Fiéis', 'desenvolver', 3),
           ('Promissores', 'desenvolver', 4), ('Novos Clientes', 'desenvolver', 5), ('Precisam Atenção', 'recuperar', 6),
           ('Não Perder', 'recuperar', 7), ('Em Risco', 'recuperar', 8), ('Prestes a Dormir', 'reativar', 9),
           ('Hibernando', 'reativar', 10), ('Perdidos', 'reativar', 11)
  ), grps(key, ord) AS (
    VALUES ('proteger', 1), ('recuperar', 2), ('desenvolver', 3), ('reativar', 4)
  ), s AS MATERIALIZED (
    SELECT x.customer_id, x.segment_name, x.r_score, x.f_score, x.recency_days, x.in_window,
           coalesce(x.orders_in_window, x.orders_count, 0) AS orders_w,
           coalesce(x.revenue_in_window, x.revenue_total, 0) AS revenue_w,
           x.coupon_orders_in_window AS coupon_w,
           coalesce(x.revenue_total, 0) AS revenue_all,
           CASE WHEN v_admin THEN p.profit_in_window END AS profit_w,
           CASE WHEN v_admin THEN p.orders_missing_cost END AS missing_w
    FROM public.customer_rfm_snapshots x
    LEFT JOIN public.customer_rfm_profit p ON p.integration_id = x.integration_id AND p.customer_id = x.customer_id
    WHERE x.integration_id = p_integration_id AND x.reference_date = v_ref
  ), act AS (
    SELECT * FROM s WHERE s.in_window
  ), seg AS (
    SELECT a.segment_name, count(*)::int AS customers, sum(a.revenue_w) AS revenue, sum(a.profit_w) AS profit,
           avg(a.recency_days) AS avg_rec, avg(a.orders_w) AS avg_orders, avg(a.revenue_w) AS avg_rev,
           sum(a.coupon_w) AS coupon_orders, sum(a.orders_w) FILTER (WHERE a.coupon_w IS NOT NULL) AS orders_with_info
    FROM act a GROUP BY a.segment_name
  ), cats AS (
    SELECT a.segment_name, c.category_name, count(DISTINCT c.customer_id)::int AS n,
           row_number() OVER (PARTITION BY a.segment_name ORDER BY count(DISTINCT c.customer_id) DESC, c.category_name) AS rk
    FROM act a
    JOIN public.customer_rfm_category_snapshots c
      ON c.integration_id = p_integration_id AND c.customer_id = a.customer_id
    WHERE c.category_name <> 'Sem Categoria' AND c.last_order_date >= v_wstart
    GROUP BY a.segment_name, c.category_name
  ), cell AS (
    SELECT a.r_score AS r, a.f_score AS f, a.segment_name, count(*)::int AS n, sum(a.revenue_w) AS rev, sum(a.profit_w) AS prof
    FROM act a GROUP BY a.r_score, a.f_score, a.segment_name
  ), mv AS (
    SELECT c.from_segment, c.to_segment, c.direction, count(*)::int AS n, coalesce(sum(c.revenue_total), 0) AS rev
    FROM public.rfm_segment_changes c
    WHERE c.integration_id = p_integration_id
      AND c.changed_on >= current_date - 30
      AND c.direction IS NOT NULL
    GROUP BY c.from_segment, c.to_segment, c.direction
  ), al AS (
    SELECT r.id, r.alert_type, r.title, r.description, r.severity, r.reference_date, r.is_read, r.created_at
    FROM public.rfm_alerts r
    WHERE r.integration_id = p_integration_id
      AND r.reference_date >= to_char(current_date - 30, 'YYYY-MM-DD')
      AND r.alert_type IN ('best_cooling', 'best_lost', 'new_not_returning', 'reactivated', 'repurchase_drop')
    ORDER BY r.reference_date DESC, r.created_at DESC
    LIMIT 10
  )
  SELECT jsonb_build_object(
    'integration_id', p_integration_id,
    'reference_date', to_char(v_ref, 'YYYY-MM-DD'),
    'computed_at', coalesce(v_eff->>'computed_at',
                            (SELECT to_char(max(x.updated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                             FROM public.customer_rfm_snapshots x WHERE x.integration_id = p_integration_id)),
    'settings', v_settings,
    'effective', v_eff,
    'can_edit', v_admin,
    'profit', CASE WHEN v_admin THEN (
      SELECT jsonb_build_object(
        'computed', EXISTS (SELECT 1 FROM public.customer_rfm_profit cp WHERE cp.integration_id = p_integration_id),
        'active', round(coalesce(sum(s.profit_w) FILTER (WHERE s.in_window), 0), 2),
        'orders_active', coalesce(sum(s.orders_w) FILTER (WHERE s.in_window), 0)::int,
        'orders_missing_cost', coalesce(sum(s.missing_w) FILTER (WHERE s.in_window), 0)::int,
        'fees_configured', coalesce(v_fees, false),
        'tax_configured', coalesce(v_tax, false)
      ) FROM s) END,
    'totals', (
      SELECT jsonb_build_object(
        'customers_all', count(*)::int,
        'customers_active', count(*) FILTER (WHERE s.in_window)::int,
        'customers_historic', count(*) FILTER (WHERE NOT s.in_window)::int,
        'revenue_active', round(coalesce(sum(s.revenue_w) FILTER (WHERE s.in_window), 0), 2),
        'revenue_historic', round(coalesce(sum(s.revenue_all) FILTER (WHERE NOT s.in_window), 0), 2),
        'repeat_rate_active', coalesce(round(100.0 * count(*) FILTER (WHERE s.in_window AND s.orders_w >= 2)
                                             / nullif(count(*) FILTER (WHERE s.in_window), 0), 1), 0),
        'avg_ticket_active', coalesce(round(sum(s.revenue_w) FILTER (WHERE s.in_window)
                                            / nullif(sum(s.orders_w) FILTER (WHERE s.in_window), 0), 2), 0),
        'window_start', to_char(v_wstart, 'YYYY-MM-DD')
      ) FROM s
    ),
    'groups', (
      SELECT jsonb_agg(jsonb_build_object(
               'key', g.key,
               'customers', coalesce((SELECT sum(sg.customers) FROM seg sg JOIN cat ON cat.name = sg.segment_name WHERE cat.grp = g.key), 0)::int,
               'revenue', round(coalesce((SELECT sum(sg.revenue) FROM seg sg JOIN cat ON cat.name = sg.segment_name WHERE cat.grp = g.key), 0), 2),
               'profit', CASE WHEN v_admin THEN round(coalesce((SELECT sum(sg.profit) FROM seg sg JOIN cat ON cat.name = sg.segment_name WHERE cat.grp = g.key), 0), 2) END
             ) ORDER BY g.ord)
      FROM grps g
    ),
    'segments', (
      SELECT jsonb_agg(jsonb_build_object(
               'name', cat.name,
               'group', cat.grp,
               'customers', coalesce(sg.customers, 0),
               'revenue', round(coalesce(sg.revenue, 0), 2),
               'profit', CASE WHEN v_admin THEN round(coalesce(sg.profit, 0), 2) END,
               'avg_recency_days', round(coalesce(sg.avg_rec, 0), 1),
               'avg_orders', round(coalesce(sg.avg_orders, 0), 2),
               'avg_revenue', round(coalesce(sg.avg_rev, 0), 2),
               'coupon_share', CASE WHEN coalesce(sg.orders_with_info, 0) > 0
                                    THEN round(100.0 * sg.coupon_orders / sg.orders_with_info, 1) END,
               'top_categories', coalesce((
                  SELECT jsonb_agg(jsonb_build_object('name', ct.category_name, 'customers', ct.n) ORDER BY ct.rk)
                  FROM cats ct WHERE ct.segment_name = cat.name AND ct.rk <= 3), '[]'::jsonb)
             ) ORDER BY cat.rank)
      FROM cat LEFT JOIN seg sg ON sg.segment_name = cat.name
    ),
    'grid', (
      SELECT jsonb_agg(jsonb_build_object(
               'r', gr.r, 'f', gf.f,
               'customers', coalesce((SELECT sum(c.n) FROM cell c WHERE c.r = gr.r AND c.f = gf.f), 0)::int,
               'revenue', round(coalesce((SELECT sum(c.rev) FROM cell c WHERE c.r = gr.r AND c.f = gf.f), 0), 2),
               'profit', CASE WHEN v_admin THEN round(coalesce((SELECT sum(c.prof) FROM cell c WHERE c.r = gr.r AND c.f = gf.f), 0), 2) END,
               'segments', coalesce((
                  SELECT jsonb_agg(jsonb_build_object('name', c.segment_name, 'customers', c.n) ORDER BY c.n DESC, c.segment_name)
                  FROM cell c WHERE c.r = gr.r AND c.f = gf.f), '[]'::jsonb)
             ) ORDER BY gr.r DESC, gf.f)
      FROM generate_series(1, 5) AS gr(r) CROSS JOIN generate_series(1, 5) AS gf(f)
    ),
    'movement', jsonb_build_object(
      'days', 30,
      'up', coalesce((SELECT sum(m.n) FROM mv m WHERE m.direction = 'up'), 0)::int,
      'down', coalesce((SELECT sum(m.n) FROM mv m WHERE m.direction = 'down'), 0)::int,
      'transitions', coalesce((
         SELECT jsonb_agg(jsonb_build_object('from', m.from_segment, 'to', m.to_segment, 'customers', m.n,
                                             'revenue', round(m.rev, 2), 'direction', m.direction)
                          ORDER BY m.n DESC, m.from_segment, m.to_segment)
         FROM mv m), '[]'::jsonb)
    ),
    'alerts', coalesce((
       SELECT jsonb_agg(jsonb_build_object('id', a.id, 'alert_type', a.alert_type, 'title', a.title,
                                           'description', a.description, 'severity', a.severity,
                                           'reference_date', a.reference_date, 'is_read', a.is_read)
                        ORDER BY a.reference_date DESC, a.created_at DESC)
       FROM al a), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_rfm_overview(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_rfm_overview(uuid) TO authenticated, service_role;
