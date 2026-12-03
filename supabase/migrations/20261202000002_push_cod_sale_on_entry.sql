-- Aviso de venda no celular: "pagamento na entrega" já na compra (02/12/2026, pedido do usuário).
--
-- Pedido da Loja Integrada com pagamento na entrega entra como "Pagamento em análise" (#101, #102, #103 e #106 da
-- Outback) e só vira "Pedido Pago" quando o cliente paga na entrega. A regra de venda do dashboard
-- (`li_status_is_sale`) não conta "análise", então o aviso só saía na entrega: o #106 foi comprado em 30/11 20:06 e
-- avisado em 01/12 16:44. Para a loja ele já é venda na compra (vai separar e entregar), então agora o aviso sai na
-- compra, com "pagamento na entrega" no texto.
--
-- Só o AVISO muda: a receita do dashboard, da aba Vendas e do Lucro real continua contando o pedido só quando pago.
-- Formas vistas: Outback `proxy-entrega-v1-entrega`, Use Chronic `entrega` (nome "Pagamento na entrega").
-- Continua 1 aviso por pedido (dedupe_key): quando o pedido vira "Pedido Pago" não sai outro.

CREATE OR REPLACE FUNCTION public.push_li_is_cod(_raw jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  SELECT coalesce(_raw->'pagamentos'->0->'forma_pagamento'->>'codigo', '') ~* 'entrega'
      OR coalesce(_raw->'pagamentos'->0->'forma_pagamento'->>'nome', '') ~* 'na entrega'
$$;

CREATE OR REPLACE FUNCTION public.push_li_order_notifies(_status text, _raw jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  -- venda (mesma regra do dashboard) OU pagamento na entrega ainda não pago, desde que não cancelado/devolvido
  SELECT public.li_status_is_sale(_status)
      OR (public.push_li_is_cod(_raw) AND _status IS NOT NULL
          AND _status !~* '(cancel|devolvid|chargeback|estorn|reembols|recusad|n[aã]o aprovad)')
$$;

-- As duas rodam no WHEN dos gatilhos com o papel de quem grava o pedido (service_role da sincronização):
-- NÃO revogar a execução (como `li_status_is_sale`), senão a gravação de pedidos falha.
GRANT EXECUTE ON FUNCTION public.push_li_is_cod(jsonb) TO postgres, service_role, authenticated;
GRANT EXECUTE ON FUNCTION public.push_li_order_notifies(text, jsonb) TO postgres, service_role, authenticated;

CREATE OR REPLACE FUNCTION public.push_enqueue_li_sale()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _total numeric;
  _store text;
BEGIN
  IF NEW.created_at_remote IS NULL OR NEW.created_at_remote < now() - interval '7 days' THEN
    RETURN NULL;
  END IF;
  _total := coalesce(nullif(NEW.totals_json->>'total', '')::numeric, nullif(NEW.raw_json->>'valor_total', '')::numeric);
  SELECT t.name INTO _store FROM public.tenants t WHERE t.id = NEW.tenant_id;
  INSERT INTO public.push_outbox (tenant_id, kind, title, body, url, tag, ref_table, ref_id, dedupe_key)
  VALUES (
    NEW.tenant_id, 'sale',
    '💰 Nova venda · ' || public.push_brl(_total),
    concat_ws(' · ', _store, 'Pedido #' || NEW.order_number, public.push_short_name(NEW.raw_json->'cliente'->>'nome'), 'Loja Integrada',
              CASE WHEN public.push_li_is_cod(NEW.raw_json) THEN 'pagamento na entrega' END),
    '/sales/' || NEW.integration_id, 'sale-' || NEW.id, 'li_orders', NEW.id, 'sale:li:' || NEW.id
  )
  ON CONFLICT (dedupe_key) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_enqueue_li_sale (pedido %): %', NEW.id, SQLERRM;
  RETURN NULL;
END
$$;

CREATE OR REPLACE TRIGGER trg_push_li_sale_insert
  AFTER INSERT ON public.li_orders
  FOR EACH ROW WHEN (public.push_li_order_notifies(NEW.status_name, NEW.raw_json))
  EXECUTE FUNCTION public.push_enqueue_li_sale();

-- pedido que entra "aguardando pagamento" (ou sem status/forma de pagamento, na gravação em 2 etapas) avisa quando
-- passa a valer: por isso também olha `raw_json`, onde está a forma de pagamento
CREATE OR REPLACE TRIGGER trg_push_li_sale_update
  AFTER UPDATE OF status_name, raw_json ON public.li_orders
  FOR EACH ROW WHEN (public.push_li_order_notifies(NEW.status_name, NEW.raw_json)
                     AND NOT public.push_li_order_notifies(OLD.status_name, OLD.raw_json))
  EXECUTE FUNCTION public.push_enqueue_li_sale();
