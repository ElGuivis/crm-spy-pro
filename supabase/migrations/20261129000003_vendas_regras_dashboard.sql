-- 29/11/2026 — Aba "Vendas" do dashboard com as mesmas regras de receita do resto do dashboard.
-- A tela baixava os pedidos dos últimos 30 dias e somava no navegador: do Bling entravam TODOS (cancelados e as
-- cópias dos pedidos da Loja Integrada que chegam pelo canal LI do Bling), então a Outback via receita em dobro e
-- diferente do dashboard e da aba Lucro real. Agora a conta é feita aqui, com as regras únicas:
--   LI    = li_status_is_sale(status_name), valor = totals_json.total
--   Bling = bling_status_is_sale(integração, situação) e NOT bling_order_is_li_copy (a cópia nem entra no total)
-- Mesmo formato que o hook useSalesAnalytics devolvia (revenueByChannel, ticketEvolution, topProducts,
-- conversionFunnel, totalRevenue, totalOrders, avgTicket). Mudou regra de receita: mudar também get_dashboard_stats,
-- get_dashboard_health e profit_order_lines.
CREATE OR REPLACE FUNCTION public.get_sales_analytics(_tenant_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
SET "TimeZone" = 'America/Sao_Paulo'
AS $$
DECLARE
  _since timestamptz := now() - interval '30 days';
  _result jsonb;
BEGIN
  IF NOT public.caller_has_tenant(_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  WITH li AS (
    SELECT o.id, o.created_at_remote AS at, o.status_name,
           coalesce((o.totals_json->>'total')::numeric, 0) AS revenue,
           public.li_status_is_sale(o.status_name) AS sale
    FROM public.li_orders o
    WHERE o.tenant_id = _tenant_id AND o.created_at_remote >= _since
  ),
  bl AS (
    SELECT o.id, o.data_criacao AS at, coalesce(o.valor_total, 0) AS revenue,
           public.bling_status_is_sale(o.integration_id, o.situacao_id) AS sale
    FROM public.bling_orders o
    WHERE o.tenant_id = _tenant_id AND o.data_criacao >= _since
      AND NOT public.bling_order_is_li_copy(o.tenant_id, o.numero_loja)
  ),
  sales AS (
    SELECT 'li'::text AS source, id, at, revenue FROM li WHERE sale
    UNION ALL
    SELECT 'bling'::text, id, at, revenue FROM bl WHERE sale
  ),
  days AS (
    SELECT (current_date - g)::date AS d FROM generate_series(13, 0, -1) AS g
  ),
  ticket AS (
    SELECT d.d, coalesce(sum(s.revenue), 0) AS total, count(s.id) AS n
    FROM days d
    LEFT JOIN sales s ON s.at::date = d.d
    GROUP BY d.d
  ),
  products AS (
    SELECT coalesce(nullif(i.name, ''), 'Sem nome') AS name,
           coalesce(i.price, 0) * coalesce(i.qty, 0) AS revenue, coalesce(i.qty, 0)::numeric AS qty
    FROM li JOIN public.li_order_items i ON i.order_id = li.id
    WHERE li.sale
    UNION ALL
    SELECT coalesce(nullif(i.produto_nome, ''), 'Sem nome'), coalesce(i.valor_total, 0), coalesce(i.quantidade, 0)
    FROM bl JOIN public.bling_order_items i ON i.order_id = bl.id
    WHERE bl.sale
  ),
  -- agrupado pelo rótulo mostrado (30 letras): o mesmo produto vendido na LI e no Bling (nomes de variação
  -- diferentes) aparecia duas vezes com o mesmo rótulo
  top_products AS (
    SELECT left(name, 30) AS name, sum(revenue) AS revenue, round(sum(qty), 2) AS quantity
    FROM products GROUP BY left(name, 30)
    ORDER BY sum(revenue) DESC
    LIMIT 8
  ),
  totals AS (
    SELECT
      (SELECT coalesce(sum(revenue), 0) FROM li WHERE sale) AS li_revenue,
      (SELECT count(*) FROM li WHERE sale) AS li_orders,
      (SELECT coalesce(sum(revenue), 0) FROM bl WHERE sale) AS bl_revenue,
      (SELECT count(*) FROM bl WHERE sale) AS bl_orders,
      (SELECT count(*) FROM li) + (SELECT count(*) FROM bl) AS all_orders,
      (SELECT count(*) FROM li WHERE sale AND status_name = 'Pedido Entregue') AS li_delivered
  )
  SELECT jsonb_build_object(
    'revenueByChannel', (
      SELECT coalesce(jsonb_agg(ch ORDER BY ord), '[]'::jsonb) FROM (
        SELECT 1 AS ord, jsonb_build_object('name', 'Loja Integrada', 'revenue', round(t.li_revenue, 2), 'orders', t.li_orders) AS ch
        FROM totals t WHERE t.li_revenue > 0
        UNION ALL
        SELECT 2, jsonb_build_object('name', 'Bling', 'revenue', round(t.bl_revenue, 2), 'orders', t.bl_orders)
        FROM totals t WHERE t.bl_revenue > 0
      ) x),
    'ticketEvolution', (
      SELECT jsonb_agg(jsonb_build_object('date', to_char(tk.d, 'YYYY-MM-DD'),
        'ticket', CASE WHEN tk.n > 0 THEN round(tk.total / tk.n) ELSE 0 END) ORDER BY tk.d)
      FROM ticket tk),
    'topProducts', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', tp.name, 'revenue', round(tp.revenue, 2), 'quantity', tp.quantity)
        ORDER BY tp.revenue DESC), '[]'::jsonb)
      FROM top_products tp),
    'conversionFunnel', (
      SELECT jsonb_build_array(
        jsonb_build_object('stage', 'Pedidos Totais', 'value', t.all_orders),
        jsonb_build_object('stage', 'Pedidos Efetivos', 'value', t.li_orders + t.bl_orders),
        jsonb_build_object('stage', 'Entregues', 'value', t.li_delivered + t.bl_orders))
      FROM totals t),
    'totalRevenue', (SELECT round(t.li_revenue + t.bl_revenue, 2) FROM totals t),
    'totalOrders', (SELECT t.li_orders + t.bl_orders FROM totals t),
    'avgTicket', (SELECT CASE WHEN t.li_orders + t.bl_orders > 0
                    THEN round((t.li_revenue + t.bl_revenue) / (t.li_orders + t.bl_orders), 2) ELSE 0 END FROM totals t)
  ) INTO _result;

  RETURN _result;
END
$$;

REVOKE ALL ON FUNCTION public.get_sales_analytics(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sales_analytics(uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
