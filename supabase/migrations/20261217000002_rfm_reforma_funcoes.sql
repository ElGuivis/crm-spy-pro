-- Reforma da Matriz RFM (17/12/2026), parte 2: funções.
--   rfm_is_generic_customer : "Consumidor Final" e afins do PDV (Bling) não entram na matriz
--   rfm_customer_metrics    : 1 linha por cliente com venda (o rfm-calculator não baixa mais pedidos nem raw_json)
--   rfm_category_metrics    : jsonb com 1 item por cliente+categoria (RFM por categoria, sem baixar itens nem produtos)
--   get_rfm_overview        : agregados da base ativa no formato RFMOverview (src/lib/rfm/types.ts)
--   save_rfm_settings       : régua por integração (só dono/admin)
--   rfm_refresh_audience    : aceita segment_names / priority_group / in_window (as chaves antigas seguem iguais)
--   estimate_email_audience : o público RFM lia a coluna inexistente customer_rfm_snapshots.customer_data (dava erro)
-- Idempotente (CREATE OR REPLACE). Testada em produção com BEGIN ... ROLLBACK.
-- Nomes de segmento e grupos: iguais a src/lib/rfm/segments.ts e supabase/functions/rfm-calculator/rfm-segments.ts
-- (teste scripts/rfm-segments-sync.test.ts confere os três).

-- =====================================================================================
-- 0) Cliente genérico do Bling (PDV): "Consumidor Final", balcão, não identificado...
--    Pelo NOME (ou sem nome e sem nenhum contato). Cliente com nome de pessoa e sem contato FICA:
--    na Outback são 10 clientes conhecidos da loja física (ex.: "Alessandra (TIO RONNIE)", 3 compras).
-- =====================================================================================
CREATE OR REPLACE FUNCTION public.rfm_is_generic_customer(p_name text, p_doc text, p_email text, p_phone text)
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN nullif(btrim(coalesce(p_name, '')), '') IS NULL
      THEN nullif(regexp_replace(coalesce(p_doc, ''), '\D', '', 'g'), '') IS NULL
       AND nullif(btrim(coalesce(p_email, '')), '') IS NULL
       AND nullif(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), '') IS NULL
    ELSE lower(btrim(p_name)) ~ '(consumidor|cliente) *(final|balc[aã]o|padr[aã]o|avulso|gen[eé]rico|n[aã]o identificado|diversos?)'
      OR lower(btrim(p_name)) ~ '^(consumidor|cliente|balc[aã]o|venda (balc[aã]o|avulsa|loja)|n[aã]o identificado|sem cadastro|diversos?)$'
  END
$$;

-- =====================================================================================
-- 1) Métricas por cliente (histórico inteiro + janela). Só service_role (o rfm-calculator).
--    LI   : venda = li_status_is_sale(status_name); valor = totals_json->>'total' (igual ao painel);
--           cliente = customer_id, senão 'li_<id do cliente na loja>' (mesmo formato de hoje);
--           contato do pedido MAIS RECENTE (raw_json->'cliente'); cupom = raw_json->'cupom_desconto'->>'codigo'.
--    Bling: venda = bling_status_is_sale(integração, situacao_id) e NÃO cópia de pedido da LI
--           (bling_order_is_li_copy: a cópia já conta na matriz da Loja Integrada da mesma loja, o painel
--           também tira, e get_dashboard_stats soma as matrizes das duas integrações);
--           cliente = cliente_id; contato do cadastro (bling_customers), senão do pedido; sem cliente genérico.
--           O Bling não informa cupom: coupon_orders_window = NULL.
--    second_order_at = 1ª compra pelo menos 1 dia depois da primeira (pedido dividido no mesmo dia não é
--    recompra: na Use Chronic 59 de 539 "2ªs compras" eram no mesmo dia e baixavam o ciclo de 98 para 77 dias).
--    Intervalos (média/desvio) = entre compras seguidas do histórico inteiro (previsão de recompra).
--    Paginação por cursor (o PostgREST devolve no máximo 1.000 linhas): p_after = último customer_id
--    recebido, p_limit = tamanho da página. Sem os dois, devolve tudo (uso direto no banco).
-- =====================================================================================
CREATE OR REPLACE FUNCTION public.rfm_customer_metrics(
  p_integration_id uuid,
  p_window_start timestamptz,
  p_after text DEFAULT NULL,
  p_limit integer DEFAULT NULL
)
RETURNS TABLE (
  customer_id text,
  customer_name text,
  customer_email text,
  customer_phone text,
  customer_doc text,
  first_order_at timestamptz,
  second_order_at timestamptz,
  last_order_at timestamptz,
  orders_all integer,
  revenue_all numeric,
  orders_window integer,
  revenue_window numeric,
  coupon_orders_window integer,
  avg_interval_days numeric,
  stddev_interval_days numeric
)
LANGUAGE plpgsql STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_type text;
BEGIN
  SELECT i.type INTO v_type FROM public.integrations i WHERE i.id = p_integration_id;
  IF v_type IS NULL THEN
    RETURN;
  END IF;

  IF v_type IN ('bling', 'bling_v3') THEN
    RETURN QUERY
    WITH o AS (
      SELECT bo.id, bo.cliente_id::text AS cid, bo.data_criacao AS at, coalesce(bo.valor_total, 0)::numeric AS total
      FROM public.bling_orders bo
      WHERE bo.integration_id = p_integration_id
        AND bo.cliente_id IS NOT NULL
        AND bo.data_criacao IS NOT NULL
        AND public.bling_status_is_sale(bo.integration_id, bo.situacao_id::bigint)
        AND NOT public.bling_order_is_li_copy(bo.tenant_id, bo.numero_loja)
    ), d AS (
      SELECT o.*, first_value(o.at) OVER w AS first_c,
             extract(epoch FROM o.at - lag(o.at) OVER w) / 86400.0 AS gap
      FROM o
      WINDOW w AS (PARTITION BY o.cid ORDER BY o.at, o.id)
    ), agg AS (
      SELECT d.cid,
             min(d.at) AS first_at,
             min(d.at) FILTER (WHERE d.at >= d.first_c + interval '1 day') AS second_at,
             max(d.at) AS last_at,
             count(*)::int AS n_all,
             sum(d.total) AS rev_all,
             count(*) FILTER (WHERE d.at >= p_window_start)::int AS n_win,
             coalesce(sum(d.total) FILTER (WHERE d.at >= p_window_start), 0) AS rev_win,
             avg(d.gap) AS avg_gap,
             CASE WHEN count(d.gap) > 1 THEN stddev_pop(d.gap) END AS sd_gap,
             (array_agg(d.id ORDER BY d.at DESC, d.id DESC))[1] AS last_id
      FROM d
      GROUP BY d.cid
    ), contact AS (
      SELECT a.*,
             coalesce(nullif(btrim(bc.nome), ''), nullif(btrim(lo.cliente_nome), '')) AS c_name,
             coalesce(nullif(btrim(bc.email), ''), nullif(btrim(lo.cliente_email), '')) AS c_email,
             coalesce(nullif(btrim(bc.celular), ''), nullif(btrim(bc.telefone), ''), nullif(btrim(lo.cliente_telefone), '')) AS c_phone,
             coalesce(nullif(btrim(bc.cpf_cnpj), ''), nullif(btrim(lo.cliente_cpf_cnpj), '')) AS c_doc
      FROM agg a
      JOIN public.bling_orders lo ON lo.id = a.last_id
      LEFT JOIN public.bling_customers bc ON bc.integration_id = p_integration_id AND bc.bling_id = a.cid::bigint
    )
    SELECT c.cid, c.c_name, c.c_email, c.c_phone, c.c_doc,
           c.first_at, c.second_at, c.last_at, c.n_all, c.rev_all, c.n_win, c.rev_win,
           NULL::int,
           c.avg_gap, c.sd_gap
    FROM contact c
    WHERE NOT public.rfm_is_generic_customer(c.c_name, c.c_doc, c.c_email, c.c_phone)
      AND (p_after IS NULL OR c.cid > p_after)
    ORDER BY c.cid
    LIMIT p_limit;
  ELSE
    RETURN QUERY
    WITH o AS (
      SELECT lo.id,
             coalesce(lo.customer_id::text,
                      CASE WHEN (lo.raw_json->'cliente'->>'id') ~ '^[0-9]+(\.[0-9]+)?$'
                           THEN 'li_' || round((lo.raw_json->'cliente'->>'id')::numeric)::text END) AS cid,
             lo.created_at_remote AS at,
             coalesce(nullif(lo.totals_json->>'total', '')::numeric, 0) AS total,
             -- só abre o raw_json dos pedidos da janela
             CASE WHEN lo.created_at_remote >= p_window_start
                  THEN coalesce(btrim(lo.raw_json->'cupom_desconto'->>'codigo'), '') <> '' END AS coupon
      FROM public.li_orders lo
      WHERE lo.integration_id = p_integration_id
        AND lo.created_at_remote IS NOT NULL
        AND public.li_status_is_sale(lo.status_name)
    ), d AS (
      SELECT o.*, first_value(o.at) OVER w AS first_c,
             extract(epoch FROM o.at - lag(o.at) OVER w) / 86400.0 AS gap
      FROM o
      WHERE o.cid IS NOT NULL
      WINDOW w AS (PARTITION BY o.cid ORDER BY o.at, o.id)
    ), agg AS (
      SELECT d.cid,
             min(d.at) AS first_at,
             min(d.at) FILTER (WHERE d.at >= d.first_c + interval '1 day') AS second_at,
             max(d.at) AS last_at,
             count(*)::int AS n_all,
             sum(d.total) AS rev_all,
             count(*) FILTER (WHERE d.at >= p_window_start)::int AS n_win,
             coalesce(sum(d.total) FILTER (WHERE d.at >= p_window_start), 0) AS rev_win,
             count(*) FILTER (WHERE d.coupon)::int AS n_coupon,
             avg(d.gap) AS avg_gap,
             CASE WHEN count(d.gap) > 1 THEN stddev_pop(d.gap) END AS sd_gap,
             (array_agg(d.id ORDER BY d.at DESC, d.id DESC))[1] AS last_id
      FROM d
      GROUP BY d.cid
    ), page AS (
      SELECT a.* FROM agg a
      WHERE p_after IS NULL OR a.cid > p_after
      ORDER BY a.cid
      LIMIT p_limit
    )
    -- jsonb_to_record abre o raw_json uma vez só (cada `raw_json->...` descompactava o pedido de novo)
    SELECT a.cid,
           nullif(btrim(x.cliente->>'nome'), ''),
           nullif(btrim(x.cliente->>'email'), ''),
           coalesce(nullif(btrim(x.cliente->>'telefone_celular'), ''), nullif(btrim(x.cliente->>'telefone_principal'), '')),
           coalesce(nullif(btrim(x.cliente->>'cpf'), ''), nullif(btrim(x.cliente->>'cnpj'), '')),
           a.first_at, a.second_at, a.last_at, a.n_all, a.rev_all, a.n_win, a.rev_win, a.n_coupon,
           a.avg_gap, a.sd_gap
    FROM page a
    JOIN public.li_orders lo ON lo.id = a.last_id
    CROSS JOIN LATERAL jsonb_to_record(lo.raw_json) AS x(cliente jsonb)
    ORDER BY a.cid;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.rfm_customer_metrics(uuid, timestamptz, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rfm_customer_metrics(uuid, timestamptz, text, integer) TO service_role;

-- =====================================================================================
-- 2) Métricas por cliente + categoria (RFM por categoria). Só service_role.
--    Devolve UM jsonb (lista de objetos) para não paginar: o cálculo inteiro leva ~0,3 s e o PostgREST
--    corta conjuntos de linhas em 1.000 (cada página repetiria o cálculo).
--    LI: categoria = 1ª categoria do produto (raw_json->categorias[0]); variação sem categoria usa a do
--        produto pai. Vem o id da categoria (o nome vem da API da loja, no rfm-calculator).
--    Bling: categoria do produto (ou do pai), pelo nome. Mesmas regras de venda de rfm_customer_metrics.
--    Item: [{customer_id, category_id, category_name, last_order_at, orders_all, revenue_all,
--            orders_window, revenue_window}]
-- =====================================================================================
CREATE OR REPLACE FUNCTION public.rfm_category_metrics(p_integration_id uuid, p_window_start timestamptz)
RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path TO 'public'
AS $$
DECLARE
  v_type text;
  v_out jsonb;
BEGIN
  SELECT i.type INTO v_type FROM public.integrations i WHERE i.id = p_integration_id;
  IF v_type IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  IF v_type IN ('bling', 'bling_v3') THEN
    WITH o AS (
      SELECT bo.id, bo.cliente_id::text AS cid, bo.data_criacao AS at
      FROM public.bling_orders bo
      WHERE bo.integration_id = p_integration_id
        AND bo.cliente_id IS NOT NULL
        AND bo.data_criacao IS NOT NULL
        AND public.bling_status_is_sale(bo.integration_id, bo.situacao_id::bigint)
        AND NOT public.bling_order_is_li_copy(bo.tenant_id, bo.numero_loja)
    ), it AS (
      SELECT o.cid, o.id AS order_id, o.at,
             coalesce(nullif(btrim(p.categoria_nome), ''), nullif(btrim(pp.categoria_nome), '')) AS cat_name,
             coalesce(p.categoria_id, pp.categoria_id)::text AS cat_id,
             coalesce(i.valor_total, coalesce(i.valor_unitario, 0) * coalesce(i.quantidade, 1), 0)::numeric AS rev
      FROM o
      JOIN public.bling_order_items i ON i.order_id = o.id
      LEFT JOIN public.bling_products p ON p.integration_id = p_integration_id AND p.bling_id = i.produto_id
      LEFT JOIN public.bling_products pp ON pp.integration_id = p_integration_id AND pp.bling_id = p.produto_pai_id
    ), g AS (
      SELECT it.cid, min(it.cat_id) AS cat_id, it.cat_name,
             max(it.at) AS last_at,
             count(DISTINCT it.order_id)::int AS n_all,
             sum(it.rev) AS rev_all,
             count(DISTINCT it.order_id) FILTER (WHERE it.at >= p_window_start)::int AS n_win,
             coalesce(sum(it.rev) FILTER (WHERE it.at >= p_window_start), 0) AS rev_win
      FROM it
      GROUP BY it.cid, it.cat_name
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'customer_id', g.cid, 'category_id', g.cat_id, 'category_name', g.cat_name,
             'last_order_at', g.last_at, 'orders_all', g.n_all, 'revenue_all', g.rev_all,
             'orders_window', g.n_win, 'revenue_window', g.rev_win)), '[]'::jsonb)
      INTO v_out
    FROM g;
  ELSE
    WITH o AS (
      SELECT lo.id,
             coalesce(lo.customer_id::text,
                      CASE WHEN (lo.raw_json->'cliente'->>'id') ~ '^[0-9]+(\.[0-9]+)?$'
                           THEN 'li_' || round((lo.raw_json->'cliente'->>'id')::numeric)::text END) AS cid,
             lo.created_at_remote AS at
      FROM public.li_orders lo
      WHERE lo.integration_id = p_integration_id
        AND lo.created_at_remote IS NOT NULL
        AND public.li_status_is_sale(lo.status_name)
    ), it AS MATERIALIZED (
      SELECT o.cid, o.id AS order_id, o.at, i.loja_integrada_product_id AS pid,
             coalesce(i.price, 0) * coalesce(i.qty, 1) AS rev
      FROM o
      JOIN public.li_order_items i ON i.order_id = o.id
      WHERE o.cid IS NOT NULL
    ), prod AS MATERIALIZED (
      -- jsonb_to_record abre o raw_json do produto uma vez só (cada `raw_json->...` descompacta de novo)
      SELECT p.loja_integrada_product_id AS pid,
             substring(x.categorias->>0 FROM '([0-9]+)/?$') AS cat_id,
             substring(x.pai FROM '([0-9]+)/?$')::int AS parent_id
      FROM public.li_products p
      CROSS JOIN LATERAL jsonb_to_record(p.raw_json) AS x(categorias jsonb, pai text)
      WHERE p.integration_id = p_integration_id
        AND p.loja_integrada_product_id IN (SELECT DISTINCT it.pid FROM it)
    ), par AS MATERIALIZED (
      -- só os pais das variações sem categoria
      SELECT pp.loja_integrada_product_id AS pid, substring(y.categorias->>0 FROM '([0-9]+)/?$') AS cat_id
      FROM public.li_products pp
      CROSS JOIN LATERAL jsonb_to_record(pp.raw_json) AS y(categorias jsonb)
      WHERE pp.integration_id = p_integration_id
        AND pp.loja_integrada_product_id IN (SELECT pr.parent_id FROM prod pr WHERE pr.cat_id IS NULL AND pr.parent_id IS NOT NULL)
    ), prod_cat AS (
      SELECT pr.pid, coalesce(pr.cat_id, pa.cat_id) AS cat_id
      FROM prod pr LEFT JOIN par pa ON pa.pid = pr.parent_id
    ), g AS (
      SELECT it.cid, pc.cat_id,
             max(it.at) AS last_at,
             count(DISTINCT it.order_id)::int AS n_all,
             sum(it.rev) AS rev_all,
             count(DISTINCT it.order_id) FILTER (WHERE it.at >= p_window_start)::int AS n_win,
             coalesce(sum(it.rev) FILTER (WHERE it.at >= p_window_start), 0) AS rev_win
      FROM it
      LEFT JOIN prod_cat pc ON pc.pid = it.pid
      GROUP BY it.cid, pc.cat_id
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'customer_id', g.cid, 'category_id', g.cat_id, 'category_name', NULL,
             'last_order_at', g.last_at, 'orders_all', g.n_all, 'revenue_all', g.rev_all,
             'orders_window', g.n_win, 'revenue_window', g.rev_win)), '[]'::jsonb)
      INTO v_out
    FROM g;
  END IF;

  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION public.rfm_category_metrics(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rfm_category_metrics(uuid, timestamptz) TO service_role;

-- =====================================================================================
-- 3) Visão geral da matriz (formato RFMOverview). Quem é da loja (ou service_role).
--    Agregados só da BASE ATIVA (in_window). Sempre 4 grupos, 11 segmentos e 25 células.
-- =====================================================================================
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
BEGIN
  SELECT i.tenant_id INTO v_tenant FROM public.integrations i WHERE i.id = p_integration_id;
  IF v_tenant IS NULL OR NOT public.caller_has_tenant(v_tenant) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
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
           coalesce(x.revenue_total, 0) AS revenue_all
    FROM public.customer_rfm_snapshots x
    WHERE x.integration_id = p_integration_id AND x.reference_date = v_ref
  ), act AS (
    SELECT * FROM s WHERE s.in_window
  ), seg AS (
    SELECT a.segment_name, count(*)::int AS customers, sum(a.revenue_w) AS revenue,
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
    SELECT a.r_score AS r, a.f_score AS f, a.segment_name, count(*)::int AS n, sum(a.revenue_w) AS rev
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
    'can_edit', public.caller_is_trusted() OR public.is_tenant_admin(auth.uid(), v_tenant),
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
               'revenue', round(coalesce((SELECT sum(sg.revenue) FROM seg sg JOIN cat ON cat.name = sg.segment_name WHERE cat.grp = g.key), 0), 2)
             ) ORDER BY g.ord)
      FROM grps g
    ),
    'segments', (
      SELECT jsonb_agg(jsonb_build_object(
               'name', cat.name,
               'group', cat.grp,
               'customers', coalesce(sg.customers, 0),
               'revenue', round(coalesce(sg.revenue, 0), 2),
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

-- =====================================================================================
-- 4) Salvar a régua (só dono/admin). rules_version sobe quando algo muda: no próximo cálculo as
--    mudanças de segmento não contam como movimento e não há alertas de queda.
-- =====================================================================================
CREATE OR REPLACE FUNCTION public.save_rfm_settings(
  p_integration_id uuid,
  p_window_months integer,
  p_recency_mode text,
  p_recency_custom integer[],
  p_frequency_custom integer[],
  p_monetary_mode text,
  p_monetary_custom numeric[]
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_tenant uuid;
  v_old public.rfm_settings%ROWTYPE;
  v_found boolean;
  v_changed boolean;
  i int;
BEGIN
  SELECT it.tenant_id INTO v_tenant FROM public.integrations it WHERE it.id = p_integration_id;
  IF v_tenant IS NULL OR NOT (public.caller_is_trusted() OR public.is_tenant_admin(auth.uid(), v_tenant)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF p_window_months IS NULL OR p_window_months NOT IN (12, 24, 36) THEN
    RAISE EXCEPTION 'Janela inválida: use 12, 24 ou 36 meses' USING ERRCODE = '22023';
  END IF;
  IF p_recency_mode IS NULL OR p_recency_mode NOT IN ('auto', 'rapido', 'medio', 'longo', 'custom') THEN
    RAISE EXCEPTION 'Modo de recência inválido' USING ERRCODE = '22023';
  END IF;
  IF p_monetary_mode IS NULL OR p_monetary_mode NOT IN ('auto', 'custom') THEN
    RAISE EXCEPTION 'Modo de valor inválido' USING ERRCODE = '22023';
  END IF;
  IF p_recency_mode = 'custom' AND p_recency_custom IS NULL THEN
    RAISE EXCEPTION 'Informe os 4 limites de recência' USING ERRCODE = '22023';
  END IF;
  IF p_monetary_mode = 'custom' AND p_monetary_custom IS NULL THEN
    RAISE EXCEPTION 'Informe os 4 limites de valor' USING ERRCODE = '22023';
  END IF;

  -- 4 valores, sem vazio, positivos e estritamente crescentes
  IF p_recency_custom IS NOT NULL THEN
    IF cardinality(p_recency_custom) <> 4 OR array_position(p_recency_custom, NULL) IS NOT NULL OR p_recency_custom[1] < 1 THEN
      RAISE EXCEPTION 'Recência: informe 4 números de dias maiores que zero' USING ERRCODE = '22023';
    END IF;
    FOR i IN 2..4 LOOP
      IF p_recency_custom[i] <= p_recency_custom[i - 1] THEN
        RAISE EXCEPTION 'Recência: cada limite tem de ser maior que o anterior' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;
  IF p_frequency_custom IS NOT NULL THEN
    -- nota 1 = abaixo do 1º limite; ele precisa ser 2 ou mais para a nota 1 querer dizer "1 pedido"
    IF cardinality(p_frequency_custom) <> 4 OR array_position(p_frequency_custom, NULL) IS NOT NULL OR p_frequency_custom[1] < 2 THEN
      RAISE EXCEPTION 'Frequência: informe 4 números de pedidos, o primeiro a partir de 2' USING ERRCODE = '22023';
    END IF;
    FOR i IN 2..4 LOOP
      IF p_frequency_custom[i] <= p_frequency_custom[i - 1] THEN
        RAISE EXCEPTION 'Frequência: cada limite tem de ser maior que o anterior' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;
  IF p_monetary_custom IS NOT NULL THEN
    IF cardinality(p_monetary_custom) <> 4 OR array_position(p_monetary_custom, NULL) IS NOT NULL OR p_monetary_custom[1] <= 0 THEN
      RAISE EXCEPTION 'Valor: informe 4 valores em reais maiores que zero' USING ERRCODE = '22023';
    END IF;
    FOR i IN 2..4 LOOP
      IF p_monetary_custom[i] <= p_monetary_custom[i - 1] THEN
        RAISE EXCEPTION 'Valor: cada limite tem de ser maior que o anterior' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;

  SELECT * INTO v_old FROM public.rfm_settings rs WHERE rs.integration_id = p_integration_id FOR UPDATE;
  v_found := FOUND;

  IF NOT v_found THEN
    -- sem linha = régua padrão (24 meses, automática, faixas padrão)
    v_changed := p_window_months <> 24 OR p_recency_mode <> 'auto' OR p_monetary_mode <> 'auto'
              OR p_recency_custom IS NOT NULL OR p_frequency_custom IS NOT NULL OR p_monetary_custom IS NOT NULL;
    INSERT INTO public.rfm_settings (integration_id, tenant_id, window_months, recency_mode, recency_custom,
                                     frequency_custom, monetary_mode, monetary_custom, rules_version, updated_at, updated_by)
    VALUES (p_integration_id, v_tenant, p_window_months, p_recency_mode, p_recency_custom,
            p_frequency_custom, p_monetary_mode, p_monetary_custom, CASE WHEN v_changed THEN 3 ELSE 2 END, now(), auth.uid());
    RETURN;
  END IF;

  v_changed := v_old.window_months IS DISTINCT FROM p_window_months::smallint
            OR v_old.recency_mode IS DISTINCT FROM p_recency_mode
            OR v_old.recency_custom IS DISTINCT FROM p_recency_custom
            OR v_old.frequency_custom IS DISTINCT FROM p_frequency_custom
            OR v_old.monetary_mode IS DISTINCT FROM p_monetary_mode
            OR v_old.monetary_custom IS DISTINCT FROM p_monetary_custom;
  IF NOT v_changed THEN
    RETURN;
  END IF;

  UPDATE public.rfm_settings
     SET window_months = p_window_months, recency_mode = p_recency_mode, recency_custom = p_recency_custom,
         frequency_custom = p_frequency_custom, monetary_mode = p_monetary_mode, monetary_custom = p_monetary_custom,
         rules_version = rules_version + 1, updated_at = now(), updated_by = auth.uid()
   WHERE integration_id = p_integration_id;
END;
$$;

REVOKE ALL ON FUNCTION public.save_rfm_settings(uuid, integer, text, integer[], integer[], text, numeric[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_rfm_settings(uuid, integer, text, integer[], integer[], text, numeric[]) TO authenticated, service_role;

-- =====================================================================================
-- 5) Públicos RFM: chaves novas de RFMAudienceRules (as antigas continuam iguais)
--    segment_names (lista; vazia = sem filtro), priority_group, in_window (true = base ativa, false = histórica)
-- =====================================================================================
CREATE OR REPLACE FUNCTION public.rfm_refresh_audience(p_audience_id uuid)
RETURNS TABLE(member_count integer, total_revenue numeric)
LANGUAGE plpgsql
SET search_path TO 'public'
AS $$
DECLARE
  a public.rfm_audiences%ROWTYPE;
  r jsonb;
  v_names text[];
  v_count integer;
  v_rev numeric;
BEGIN
  SELECT * INTO a FROM public.rfm_audiences WHERE id = p_audience_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Audiencia nao encontrada'; END IF;
  r := COALESCE(a.rules, '{}'::jsonb);

  IF jsonb_typeof(r->'segment_names') = 'array' AND jsonb_array_length(r->'segment_names') > 0 THEN
    SELECT array_agg(x) INTO v_names FROM jsonb_array_elements_text(r->'segment_names') AS x;
  END IF;

  DELETE FROM public.rfm_audience_members WHERE audience_id = a.id;

  INSERT INTO public.rfm_audience_members (audience_id, snapshot_id, tenant_id)
  SELECT a.id, s.id, a.tenant_id
  FROM public.customer_rfm_snapshots s
  WHERE s.integration_id = a.integration_id
    AND s.reference_date = (SELECT max(x.reference_date) FROM public.customer_rfm_snapshots x WHERE x.integration_id = a.integration_id)
    AND (r->>'r_min' IS NULL OR s.r_score >= (r->>'r_min')::int)
    AND (r->>'r_max' IS NULL OR s.r_score <= (r->>'r_max')::int)
    AND (r->>'f_min' IS NULL OR s.f_score >= (r->>'f_min')::int)
    AND (r->>'f_max' IS NULL OR s.f_score <= (r->>'f_max')::int)
    AND (r->>'m_min' IS NULL OR s.m_score >= (r->>'m_min')::int)
    AND (r->>'m_max' IS NULL OR s.m_score <= (r->>'m_max')::int)
    AND (r->>'segment_name' IS NULL OR s.segment_name = r->>'segment_name')
    AND (v_names IS NULL OR s.segment_name = ANY (v_names))
    AND (r->>'priority_group' IS NULL OR s.priority_group = r->>'priority_group')
    AND (r->>'in_window' IS NULL OR s.in_window = (r->>'in_window')::boolean)
    AND (r->>'churn_risk' IS NULL OR s.churn_risk = r->>'churn_risk')
    AND (r->>'min_revenue' IS NULL OR s.revenue_total >= (r->>'min_revenue')::numeric)
    AND (r->>'max_revenue' IS NULL OR s.revenue_total <= (r->>'max_revenue')::numeric)
    AND (r->>'min_orders' IS NULL OR s.orders_count >= (r->>'min_orders')::int)
    AND (r->>'max_orders' IS NULL OR s.orders_count <= (r->>'max_orders')::int)
    AND (r->>'min_aov' IS NULL OR s.aov >= (r->>'min_aov')::numeric)
    AND (r->>'max_aov' IS NULL OR s.aov <= (r->>'max_aov')::numeric);

  SELECT count(*), COALESCE(sum(s.revenue_total), 0) INTO v_count, v_rev
  FROM public.rfm_audience_members m JOIN public.customer_rfm_snapshots s ON s.id = m.snapshot_id
  WHERE m.audience_id = a.id;

  UPDATE public.rfm_audiences
     SET member_count = v_count, total_revenue = v_rev, last_calculated_at = now()
   WHERE id = a.id;

  RETURN QUERY SELECT v_count, v_rev;
END;
$$;

-- =====================================================================================
-- 6) Estimativa de público de e-mail: o ramo 'rfm' lia s.customer_data (coluna que não existe):
--    a estimativa de um público RFM sempre dava erro. Resto da função igual ao que está no banco.
-- =====================================================================================
CREATE OR REPLACE FUNCTION public.estimate_email_audience(_audience_type text, _audience_reference jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _tenant_id uuid;
  _seg_id uuid;
  _rfm_audience_id uuid;
  _ref jsonb := COALESCE(_audience_reference, '{}'::jsonb);
  _filters jsonb := COALESCE(_audience_reference->'filters', '{}'::jsonb);
  _integration_id uuid;
  _tag_ids uuid[];
  _name_contains text;
  _email_contains text;
  _phone_contains text;
  _doc_contains text;
  _updated_from timestamptz;
  _updated_to timestamptz;
  _emails text[];
  _days int;
  _total int := 0;
  _suppressed int := 0;
BEGIN
  _tenant_id := public.get_user_tenant_id(auth.uid());
  IF _tenant_id IS NULL THEN
    RAISE EXCEPTION 'Tenant not found';
  END IF;

  IF _audience_type = 'segment' THEN
    _seg_id := NULLIF(_ref->>'segment_id', '')::uuid;
    IF _seg_id IS NULL THEN
      RAISE EXCEPTION 'segment_id is required';
    END IF;
    SELECT filters INTO _filters
    FROM public.crm_segments
    WHERE id = _seg_id AND tenant_id = _tenant_id;
    IF _filters IS NULL THEN
      RAISE EXCEPTION 'segment not found';
    END IF;
  END IF;

  IF _audience_type = 'newsletter' THEN
    _days := LEAST(GREATEST(COALESCE(NULLIF(_ref->>'days', '')::int, 30), 1), 365);
    WITH candidates AS (
      SELECT DISTINCT n.email FROM public.li_newsletter_subscribers n
      WHERE n.tenant_id = _tenant_id AND NOT n.is_baseline AND n.removed_at IS NULL AND n.first_seen_at >= now() - make_interval(days => _days)
    ), suppressed AS (
      SELECT count(*)::int AS cnt FROM candidates c
      JOIN public.email_suppression_list s ON s.tenant_id = _tenant_id AND lower(s.email) = c.email
        AND s.reason IN ('unsubscribed','bounced','complained','invalid','blocked')
    )
    SELECT (SELECT count(*)::int FROM candidates), (SELECT cnt FROM suppressed) INTO _total, _suppressed;
    RETURN jsonb_build_object('total_with_email', _total, 'suppressed', _suppressed, 'eligible', GREATEST(_total - _suppressed, 0));
  END IF;

  IF _audience_type = 'rfm' THEN
    _rfm_audience_id := NULLIF(_ref->>'rfm_audience_id', '')::uuid;
    IF _rfm_audience_id IS NULL THEN
      RAISE EXCEPTION 'rfm_audience_id is required';
    END IF;
    WITH rfm_emails AS (
      SELECT DISTINCT lower(trim(s.customer_email)) AS email
      FROM public.rfm_audience_members am
      JOIN public.customer_rfm_snapshots s ON s.id = am.snapshot_id
      WHERE am.audience_id = _rfm_audience_id AND am.tenant_id = _tenant_id
        AND s.customer_email IS NOT NULL
    ), suppressed AS (
      SELECT count(*)::int AS cnt FROM rfm_emails e
      JOIN public.email_suppression_list sl ON sl.tenant_id = _tenant_id AND lower(sl.email) = e.email
        AND sl.reason IN ('unsubscribed','bounced','complained','invalid','blocked')
    )
    SELECT (SELECT count(*)::int FROM rfm_emails WHERE email IS NOT NULL AND email <> ''),
           (SELECT cnt FROM suppressed) INTO _total, _suppressed;
    RETURN jsonb_build_object('total_with_email', _total, 'suppressed', _suppressed, 'eligible', GREATEST(_total - _suppressed, 0));
  END IF;

  IF _audience_type = 'manual' THEN
    SELECT COALESCE(array_agg(value::text), ARRAY[]::text[]) INTO _emails
    FROM jsonb_array_elements_text(COALESCE(_ref->'emails', '[]'::jsonb));
    WITH candidates AS (
      SELECT DISTINCT lower(trim(e)) AS email FROM unnest(_emails) e WHERE e IS NOT NULL AND trim(e) <> ''
    ), suppressed AS (
      SELECT count(*)::int AS cnt FROM candidates c
      JOIN public.email_suppression_list s ON s.tenant_id = _tenant_id AND lower(s.email) = c.email
        AND s.reason IN ('unsubscribed','bounced','complained','invalid','blocked')
    )
    SELECT (SELECT count(*)::int FROM candidates), (SELECT cnt FROM suppressed) INTO _total, _suppressed;
    RETURN jsonb_build_object('total_with_email', _total, 'suppressed', _suppressed, 'eligible', GREATEST(_total - _suppressed, 0));
  END IF;

  -- all / filters / custom / segment all use filter-based resolution
  _integration_id := NULLIF(_filters->>'integration_id', '')::uuid;
  IF jsonb_typeof(_filters->'tag_ids') = 'array' THEN
    SELECT COALESCE(array_agg(value::uuid), ARRAY[]::uuid[]) INTO _tag_ids FROM jsonb_array_elements_text(_filters->'tag_ids');
  ELSE _tag_ids := NULL; END IF;
  _name_contains := NULLIF(_filters->>'name_contains', '');
  _email_contains := NULLIF(_filters->>'email_contains', '');
  _phone_contains := NULLIF(_filters->>'phone_contains', '');
  _doc_contains := NULLIF(_filters->>'doc_contains', '');
  _updated_from := NULLIF(_filters->>'updated_from', '')::timestamptz;
  _updated_to := NULLIF(_filters->>'updated_to', '')::timestamptz;

  WITH candidates AS (
    SELECT DISTINCT lower(c.email) AS email FROM public.li_customers c
    WHERE c.tenant_id = _tenant_id AND c.email IS NOT NULL
      AND (_integration_id IS NULL OR c.integration_id = _integration_id)
      AND (_name_contains IS NULL OR c.name ILIKE '%' || _name_contains || '%')
      AND (_email_contains IS NULL OR c.email ILIKE '%' || _email_contains || '%')
      AND (_phone_contains IS NULL OR c.phone ILIKE '%' || _phone_contains || '%')
      AND (_doc_contains IS NULL OR c.doc ILIKE '%' || _doc_contains || '%')
      AND (_updated_from IS NULL OR c.updated_at_local >= _updated_from)
      AND (_updated_to IS NULL OR c.updated_at_local <= _updated_to)
      AND (_tag_ids IS NULL OR EXISTS (
        SELECT 1 FROM public.customer_tags ct WHERE ct.tenant_id = _tenant_id AND ct.customer_id = c.id AND ct.tag_id = ANY(_tag_ids)
      ))
    UNION
    SELECT DISTINCT lower(bc.email) AS email FROM public.bling_customers bc
    WHERE bc.tenant_id = _tenant_id AND bc.email IS NOT NULL
      AND (_integration_id IS NULL OR bc.integration_id = _integration_id)
      AND (_name_contains IS NULL OR bc.nome ILIKE '%' || _name_contains || '%')
      AND (_email_contains IS NULL OR bc.email ILIKE '%' || _email_contains || '%')
      AND (_phone_contains IS NULL OR bc.celular ILIKE '%' || _phone_contains || '%' OR bc.telefone ILIKE '%' || _phone_contains || '%')
      AND (_doc_contains IS NULL OR bc.cpf_cnpj ILIKE '%' || _doc_contains || '%')
  ), suppressed AS (
    SELECT count(*)::int AS cnt FROM candidates cand
    JOIN public.email_suppression_list s ON s.tenant_id = _tenant_id AND lower(s.email) = cand.email
      AND s.reason IN ('unsubscribed','bounced','complained','invalid','blocked')
  )
  SELECT (SELECT count(*)::int FROM candidates), (SELECT cnt FROM suppressed) INTO _total, _suppressed;

  RETURN jsonb_build_object('total_with_email', _total, 'suppressed', _suppressed, 'eligible', GREATEST(_total - _suppressed, 0));
END;
$function$
;

REVOKE ALL ON FUNCTION public.estimate_email_audience(text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.estimate_email_audience(text, jsonb) TO authenticated, service_role;
