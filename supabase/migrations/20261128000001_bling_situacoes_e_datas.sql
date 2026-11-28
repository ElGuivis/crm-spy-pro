-- 28/11/2026 — Pedidos do Bling: nome do status, faturamento sem cancelados e data no fuso de Brasília.
-- 1) O pedido do Bling traz só situacao {id, valor}; o código gravava `valor` (0,1,2,4...) como nome.
--    Nomes vêm de GET /situacoes/modulos/{Vendas} (inclusive personalizados) -> bling_situacoes
--    (_shared/bling-situations.ts, atualizada no início de cada sincronização completa de pedidos).
-- 2) O dashboard somava pedidos cancelados do Bling.
-- 3) O Bling manda `data` só AAAA-MM-DD; era lido como meia-noite UTC (= dia anterior 21h em Brasília).

-- bling_situacoes já existia (migration 20260121005154, vazia; único (integration_id, situacao_id), modulo_id obrigatório).
-- Só faltava a leitura para dono de tenant fora de team_members.
DROP POLICY IF EXISTS bling_situacoes_select ON public.bling_situacoes;
CREATE POLICY bling_situacoes_select ON public.bling_situacoes FOR SELECT TO authenticated
  USING (tenant_id = (SELECT public.get_user_tenant_id((SELECT auth.uid()))));

-- Status padrão do Bling (iguais em toda conta). Personalizados herdam de um destes (id_herdado).
CREATE OR REPLACE FUNCTION public.bling_situacao_padrao(_id bigint)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE _id WHEN 6 THEN 'Em aberto' WHEN 9 THEN 'Atendido' WHEN 12 THEN 'Cancelado'
    WHEN 15 THEN 'Em andamento' WHEN 18 THEN 'Venda Agenciada' WHEN 21 THEN 'Em digitação'
    WHEN 24 THEN 'Verificado' END
$$;

-- Venda válida para faturamento: tudo menos Cancelado (12) e os personalizados que herdam dele.
CREATE OR REPLACE FUNCTION public.bling_status_is_sale(_integration_id uuid, _situacao_id bigint)
RETURNS boolean LANGUAGE sql STABLE SET search_path = public AS $$
  SELECT coalesce(_situacao_id, 0) <> 12 AND NOT EXISTS (
    SELECT 1 FROM public.bling_situacoes s
    WHERE s.integration_id = _integration_id AND s.situacao_id = _situacao_id AND s.id_herdado = 12)
$$;
GRANT EXECUTE ON FUNCTION public.bling_status_is_sale(uuid, bigint) TO authenticated;

CREATE OR REPLACE FUNCTION public.bling_orders_set_situacao_nome()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.situacao_id IS NOT NULL THEN
    NEW.situacao_nome := coalesce(
      (SELECT s.nome FROM public.bling_situacoes s WHERE s.integration_id = NEW.integration_id AND s.situacao_id = NEW.situacao_id),
      public.bling_situacao_padrao(NEW.situacao_id),
      NEW.situacao_nome);
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.bling_orders_set_situacao_nome() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bling_orders_situacao_nome ON public.bling_orders;
CREATE TRIGGER trg_bling_orders_situacao_nome BEFORE INSERT OR UPDATE OF situacao_id, situacao_nome ON public.bling_orders
  FOR EACH ROW EXECUTE FUNCTION public.bling_orders_set_situacao_nome();

-- Quando os nomes da conta mudam, renomeia os pedidos daquela situação.
CREATE OR REPLACE FUNCTION public.bling_situacoes_propagate()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  UPDATE public.bling_orders o SET situacao_nome = NEW.nome
   WHERE o.integration_id = NEW.integration_id AND o.situacao_id = NEW.situacao_id
     AND o.situacao_nome IS DISTINCT FROM NEW.nome;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.bling_situacoes_propagate() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_bling_situacoes_propagate ON public.bling_situacoes;
CREATE TRIGGER trg_bling_situacoes_propagate AFTER INSERT OR UPDATE OF nome ON public.bling_situacoes
  FOR EACH ROW EXECUTE FUNCTION public.bling_situacoes_propagate();

-- Pedidos já gravados: nome padrão agora (os personalizados entram quando bling_situacoes for preenchida).
UPDATE public.bling_orders SET situacao_nome = public.bling_situacao_padrao(situacao_id)
 WHERE situacao_id IS NOT NULL AND public.bling_situacao_padrao(situacao_id) IS NOT NULL
   AND situacao_nome IS DISTINCT FROM public.bling_situacao_padrao(situacao_id);

-- Datas: AAAA-MM-DD do Bling = dia em Brasília.
UPDATE public.bling_orders SET data_criacao = ((raw_data->>'data') || ' 00:00:00-03')::timestamptz
 WHERE raw_data->>'data' ~ '^\d{4}-\d{2}-\d{2}$' AND raw_data->>'data' <> '0000-00-00'
   AND data_criacao IS DISTINCT FROM ((raw_data->>'data') || ' 00:00:00-03')::timestamptz;
UPDATE public.bling_orders SET data_saida = ((raw_data->>'dataSaida') || ' 00:00:00-03')::timestamptz
 WHERE raw_data->>'dataSaida' ~ '^\d{4}-\d{2}-\d{2}$' AND raw_data->>'dataSaida' <> '0000-00-00'
   AND data_saida IS DISTINCT FROM ((raw_data->>'dataSaida') || ' 00:00:00-03')::timestamptz;
UPDATE public.bling_orders SET data_prevista = ((raw_data->>'dataPrevista') || ' 00:00:00-03')::timestamptz
 WHERE raw_data->>'dataPrevista' ~ '^\d{4}-\d{2}-\d{2}$' AND raw_data->>'dataPrevista' <> '0000-00-00'
   AND data_prevista IS DISTINCT FROM ((raw_data->>'dataPrevista') || ' 00:00:00-03')::timestamptz;

-- Dashboard: faturamento/vendas/top produtos do Bling sem cancelados.
CREATE OR REPLACE FUNCTION public.get_dashboard_stats(_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  result jsonb;
  _start_this_month timestamptz := date_trunc('month', now());
  _start_last_month timestamptz := date_trunc('month', now() - interval '1 month');
  _end_last_month timestamptz := date_trunc('month', now());
  _30d_ago timestamptz := now() - interval '30 days';
  
  -- Revenue vars
  _li_revenue_this_month numeric := 0;
  _li_orders_this_month bigint := 0;
  _li_revenue_last_month numeric := 0;
  _bling_revenue_this_month numeric := 0;
  _bling_orders_this_month bigint := 0;
  _bling_revenue_last_month numeric := 0;
  _avg_ticket numeric := 0;
  _total_revenue_this_month numeric := 0;
  _total_orders_this_month bigint := 0;
  _revenue_change numeric := 0;
  
  -- Messages
  _msgs_sent bigint := 0;
  _msgs_received bigint := 0;
  
  -- RFM summary
  _rfm_summary jsonb := '[]'::jsonb;
  
  -- Sales by day
  _sales_by_day jsonb := '[]'::jsonb;
  
  -- Delivered counts
  _me_delivered_this_month bigint := 0;
  _me_delivered_30d bigint := 0;
  
  -- Effective LI statuses array
  _effective_statuses text[] := ARRAY['Pedido Entregue', 'Pedido Enviado', 'Pedido Pago'];
BEGIN
  IF NOT public.caller_has_tenant(_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- LI Revenue this month (effective statuses including Pedido Pago)
  SELECT COALESCE(SUM((totals_json->>'total')::numeric), 0), COUNT(*)
  INTO _li_revenue_this_month, _li_orders_this_month
  FROM li_orders
  WHERE tenant_id = _tenant_id
    AND public.li_status_is_sale(status_name)
    AND created_at_remote >= _start_this_month;

  -- LI Revenue last month
  SELECT COALESCE(SUM((totals_json->>'total')::numeric), 0)
  INTO _li_revenue_last_month
  FROM li_orders
  WHERE tenant_id = _tenant_id
    AND public.li_status_is_sale(status_name)
    AND created_at_remote >= _start_last_month
    AND created_at_remote < _end_last_month;

  -- Bling Revenue this month
  SELECT COALESCE(SUM(valor_total), 0), COUNT(*)
  INTO _bling_revenue_this_month, _bling_orders_this_month
  FROM bling_orders
  WHERE tenant_id = _tenant_id
    AND data_criacao >= _start_this_month
    AND public.bling_status_is_sale(integration_id, situacao_id);

  -- Bling Revenue last month
  SELECT COALESCE(SUM(valor_total), 0)
  INTO _bling_revenue_last_month
  FROM bling_orders
  WHERE tenant_id = _tenant_id
    AND data_criacao >= _start_last_month
    AND data_criacao < _end_last_month
    AND public.bling_status_is_sale(integration_id, situacao_id);

  _total_revenue_this_month := _li_revenue_this_month + _bling_revenue_this_month;
  _total_orders_this_month := _li_orders_this_month + _bling_orders_this_month;
  
  IF _total_orders_this_month > 0 THEN
    _avg_ticket := _total_revenue_this_month / _total_orders_this_month;
  END IF;

  DECLARE
    _total_last numeric := _li_revenue_last_month + _bling_revenue_last_month;
  BEGIN
    IF _total_last > 0 THEN
      _revenue_change := ROUND(((_total_revenue_this_month - _total_last) / _total_last) * 100);
    END IF;
  END;

  -- Messages last 30 days
  SELECT 
    COUNT(*) FILTER (WHERE direction = 'outbound'),
    COUNT(*) FILTER (WHERE direction = 'inbound')
  INTO _msgs_sent, _msgs_received
  FROM messages
  WHERE tenant_id = _tenant_id
    AND created_at >= _30d_ago;

  -- RFM Summary (latest snapshot)
  SELECT COALESCE(jsonb_agg(row_to_json(r)), '[]'::jsonb)
  INTO _rfm_summary
  FROM (
    SELECT segment_name, COUNT(*) as count
    FROM customer_rfm_snapshots
    WHERE integration_id IN (SELECT id FROM integrations WHERE tenant_id = _tenant_id)
      AND reference_date = (
        SELECT MAX(reference_date) FROM customer_rfm_snapshots 
        WHERE integration_id IN (SELECT id FROM integrations WHERE tenant_id = _tenant_id)
      )
    GROUP BY segment_name
    ORDER BY count DESC
  ) r;

  -- Sales by day (last 30 days) - combined LI + Bling
  SELECT COALESCE(jsonb_agg(row_to_json(r) ORDER BY r.date), '[]'::jsonb)
  INTO _sales_by_day
  FROM (
    SELECT d::date as date, 
      COALESCE(li.revenue, 0) + COALESCE(bl.revenue, 0) as total,
      COALESCE(li.cnt, 0) + COALESCE(bl.cnt, 0) as count
    FROM generate_series(_30d_ago::date, now()::date, '1 day') d
    LEFT JOIN (
      SELECT created_at_remote::date as day, 
        SUM((totals_json->>'total')::numeric) as revenue,
        COUNT(*) as cnt
      FROM li_orders
      WHERE tenant_id = _tenant_id
        AND public.li_status_is_sale(status_name)
        AND created_at_remote >= _30d_ago
      GROUP BY day
    ) li ON li.day = d::date
    LEFT JOIN (
      SELECT data_criacao::date as day,
        SUM(valor_total) as revenue,
        COUNT(*) as cnt
      FROM bling_orders
      WHERE tenant_id = _tenant_id
        AND data_criacao >= _30d_ago
        AND public.bling_status_is_sale(integration_id, situacao_id)
      GROUP BY day
    ) bl ON bl.day = d::date
  ) r;

  -- ME delivered counts
  SELECT COUNT(*) INTO _me_delivered_this_month
  FROM me_shipments
  WHERE tenant_id = _tenant_id AND status = 'delivered' AND delivered_at >= _start_this_month;
  
  SELECT COUNT(*) INTO _me_delivered_30d
  FROM me_shipments
  WHERE tenant_id = _tenant_id AND status = 'delivered' AND delivered_at >= _30d_ago;

  -- Top products (this month, with 30d fallback)
  DECLARE
    _top_products jsonb := '[]'::jsonb;
    _top_products_30d jsonb := '[]'::jsonb;
  BEGIN
    -- This month
    SELECT COALESCE(jsonb_agg(row_to_json(r)), '[]'::jsonb)
    INTO _top_products
    FROM (
      SELECT name, SUM(quantity) as quantity, SUM(revenue) as revenue
      FROM (
        SELECT boi.produto_nome as name, COALESCE(boi.quantidade, 0) as quantity, COALESCE(boi.valor_total, 0) as revenue
        FROM bling_order_items boi
        JOIN bling_orders bo ON bo.id = boi.order_id
        WHERE boi.tenant_id = _tenant_id
          AND bo.data_criacao >= _start_this_month
          AND public.bling_status_is_sale(bo.integration_id, bo.situacao_id)
        UNION ALL
        SELECT oi.name, COALESCE(oi.qty, 0), COALESCE(oi.price, 0) * COALESCE(oi.qty, 0)
        FROM li_order_items oi
        JOIN li_orders o ON o.id = oi.order_id
        WHERE oi.tenant_id = _tenant_id
          AND public.li_status_is_sale(o.status_name)
          AND o.created_at_remote >= _start_this_month
      ) combined
      WHERE name IS NOT NULL
      GROUP BY name
      ORDER BY revenue DESC
      LIMIT 5
    ) r;

    -- Last 30 days (fallback)
    SELECT COALESCE(jsonb_agg(row_to_json(r)), '[]'::jsonb)
    INTO _top_products_30d
    FROM (
      SELECT name, SUM(quantity) as quantity, SUM(revenue) as revenue
      FROM (
        SELECT boi.produto_nome as name, COALESCE(boi.quantidade, 0) as quantity, COALESCE(boi.valor_total, 0) as revenue
        FROM bling_order_items boi
        JOIN bling_orders bo ON bo.id = boi.order_id
        WHERE boi.tenant_id = _tenant_id
          AND bo.data_criacao >= _30d_ago
          AND public.bling_status_is_sale(bo.integration_id, bo.situacao_id)
        UNION ALL
        SELECT oi.name, COALESCE(oi.qty, 0), COALESCE(oi.price, 0) * COALESCE(oi.qty, 0)
        FROM li_order_items oi
        JOIN li_orders o ON o.id = oi.order_id
        WHERE oi.tenant_id = _tenant_id
          AND public.li_status_is_sale(o.status_name)
          AND o.created_at_remote >= _30d_ago
      ) combined
      WHERE name IS NOT NULL
      GROUP BY name
      ORDER BY revenue DESC
      LIMIT 5
    ) r;

    result := jsonb_build_object(
      'total_revenue_this_month', _total_revenue_this_month,
      'total_orders_this_month', _total_orders_this_month,
      'revenue_change', _revenue_change,
      'avg_ticket', ROUND(_avg_ticket, 2),
      'msgs_sent_30d', _msgs_sent,
      'msgs_received_30d', _msgs_received,
      'rfm_summary', _rfm_summary,
      'sales_by_day', _sales_by_day,
      'top_products', _top_products,
      'top_products_30d', _top_products_30d,
      'me_delivered_this_month', _me_delivered_this_month,
      'me_delivered_30d', _me_delivered_30d
    );
  END;

  RETURN result;
END;
$function$

;
GRANT EXECUTE ON FUNCTION public.get_dashboard_stats(uuid) TO authenticated;
