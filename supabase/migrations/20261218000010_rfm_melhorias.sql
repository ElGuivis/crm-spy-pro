-- Melhoria da Matriz RFM (auditoria de 18/12/2026). Idempotente (CREATE OR REPLACE).
--   rfm_customer_metrics: "2ª compra" = 1ª compra em OUTRO DIA de Brasília (antes: 24 h depois da 1ª; um pedido às 23h
--   e outro à 1h do dia seguinte não contavam, e a regra do projeto é "outro dia"). Nas duas origens (Bling e LI).
--   O resto da função é a versão em produção (20261217000002), copiada do banco em 18/12/2026.
-- Conferido em transação desfeita (3 integrações, 4.885 clientes): só 14 clientes da Use Chronic mudam, e só na
-- data da 2ª compra; tempo igual (~0,5 s para as 5 páginas de 1.000).
-- Descartado (medido no mesmo dia): escolher a página ANTES de somar (CTE MATERIALIZED com os pedidos) ficou
-- 1,6x a 1,9x MAIS LENTO na base atual (~10 mil pedidos); só compensa com uma base bem maior. A regra de venda
-- li_status_is_sale tem SET search_path e não é embutida (uma chamada por pedido por página): se a base crescer,
-- comece por aí.

CREATE OR REPLACE FUNCTION public.rfm_customer_metrics(p_integration_id uuid, p_window_start timestamp with time zone, p_after text DEFAULT NULL::text, p_limit integer DEFAULT NULL::integer)
 RETURNS TABLE(customer_id text, customer_name text, customer_email text, customer_phone text, customer_doc text, first_order_at timestamp with time zone, second_order_at timestamp with time zone, last_order_at timestamp with time zone, orders_all integer, revenue_all numeric, orders_window integer, revenue_window numeric, coupon_orders_window integer, avg_interval_days numeric, stddev_interval_days numeric)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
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
             min(d.at) FILTER (
               WHERE (d.at AT TIME ZONE 'America/Sao_Paulo')::date > (d.first_c AT TIME ZONE 'America/Sao_Paulo')::date
             ) AS second_at,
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
             min(d.at) FILTER (
               WHERE (d.at AT TIME ZONE 'America/Sao_Paulo')::date > (d.first_c AT TIME ZONE 'America/Sao_Paulo')::date
             ) AS second_at,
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
$function$
;

REVOKE ALL ON FUNCTION public.rfm_customer_metrics(uuid, timestamptz, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rfm_customer_metrics(uuid, timestamptz, text, integer) TO service_role;
