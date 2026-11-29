-- 28/11/2026 — A conferência do dashboard (aviso "A receita do mês no dashboard não bate com a contagem direta")
-- continuava somando TODOS os pedidos do Bling depois que get_dashboard_stats passou a tirar os cancelados
-- (20261128000001) e as cópias de pedidos da Loja Integrada (20261128000002). Outback: 5.194,02 x 3.317,02.
-- A conta direta segue sem passar pelo RPC, mas com as mesmas regras de venda.
CREATE OR REPLACE FUNCTION public.get_dashboard_health(_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  d jsonb; v_rpc numeric; v_direct numeric; v_rfm date; v_unknown bigint;
BEGIN
  IF NOT public.caller_has_tenant(_tenant_id) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  d := public.get_dashboard_stats(_tenant_id);
  v_rpc := COALESCE((d->>'total_revenue_this_month')::numeric, 0);
  -- conferência direta (sem passar pelo RPC): LI com status de venda + Bling sem cancelados e sem cópia de pedido da LI
  SELECT COALESCE(SUM((totals_json->>'total')::numeric), 0) INTO v_direct FROM li_orders
    WHERE tenant_id = _tenant_id AND public.li_status_is_sale(status_name) AND created_at_remote >= date_trunc('month', now());
  v_direct := v_direct + COALESCE((SELECT SUM(valor_total) FROM bling_orders
    WHERE tenant_id = _tenant_id AND data_criacao >= date_trunc('month', now())
      AND public.bling_status_is_sale(integration_id, situacao_id)
      AND NOT public.bling_order_is_li_copy(tenant_id, numero_loja)), 0);
  SELECT MAX(reference_date) INTO v_rfm FROM customer_rfm_snapshots
    WHERE integration_id IN (SELECT id FROM integrations WHERE tenant_id = _tenant_id);
  SELECT COUNT(*) INTO v_unknown FROM messages
    WHERE tenant_id = _tenant_id AND created_at >= now() - interval '30 days'
      AND direction NOT IN ('inbound', 'outbound', 'system', 'internal_note');
  RETURN jsonb_build_object(
    'rfm_age_days', CASE WHEN v_rfm IS NULL THEN NULL ELSE (current_date - v_rfm) END,
    'revenue_rpc', v_rpc, 'revenue_direct', v_direct,
    'revenue_mismatch', ABS(v_rpc - v_direct) > 0.01,
    'unknown_message_directions', v_unknown
  );
END;
$function$;
