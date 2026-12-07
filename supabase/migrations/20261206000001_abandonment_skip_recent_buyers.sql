-- Recuperação de abandono: quem JÁ COMPROU não recebe carrinho/navegação abandonados.
--
-- Problema (06/12/2026): a compra só tirava a pessoa do fluxo quando o pedido era DEPOIS do abandono
-- (created_at_remote >= event_at). A Loja Integrada registra o abandono com a hora da ÚLTIMA atividade,
-- que muitas vezes vem minutos depois do pedido (ex.: pedido 9972 às 18:02, carrinho às 18:07: 3 mensagens),
-- e a navegação de quem volta ao site depois de comprar (9,4 h, 10,6 h, 19,5 h depois) virava "produto abandonado".
-- 13 envios de WhatsApp para 10 abandonos de quem tinha pedido válido antes (nas 2 lojas).
--
-- Regra nova: carrinho/navegação ABERTOS de quem tem pedido válido nos N dias antes do abandono
-- (abandonment_flows.skip_recent_buyer_days, padrão 3, 0 = desliga) saem do fluxo como 'excluded' com
-- excluded_reason = 'bought'. Conta pedido da Loja Integrada (não cancelado, mesmas regras da recuperação) e
-- venda do Bling (venda pelo atendimento/loja física; só a data, sem hora; fora as cópias da LI) desde N dias antes
-- do abandono até agora. Pedido da LI DEPOIS do abandono continua sendo recuperação ('recovered').
-- Telefone: pedido da LI por customer_key (celular OU principal; antes só o celular, e celular vazio "" escondia o principal);
-- Bling por DDD + 8 últimos dígitos (br_phone_match_key: digitado à mão, com ou sem o nono dígito). br_phone_match_key não
-- serve para li_orders aqui: tem SET search_path, não é embutida pelo planejador e deixava a função 4x mais lenta (roda a cada minuto).

ALTER TABLE public.abandonment_flows
  ADD COLUMN IF NOT EXISTS skip_recent_buyer_days integer NOT NULL DEFAULT 3;
ALTER TABLE public.abandonment_flows
  DROP CONSTRAINT IF EXISTS abandonment_flows_skip_recent_buyer_days_check,
  ADD CONSTRAINT abandonment_flows_skip_recent_buyer_days_check CHECK (skip_recent_buyer_days BETWEEN 0 AND 60);
COMMENT ON COLUMN public.abandonment_flows.skip_recent_buyer_days IS
  'Carrinho/navegação: quem tem pedido válido (LI ou venda Bling) nos N dias antes do abandono não recebe (0 = desliga).';

ALTER TABLE public.li_abandonment_campaigns
  ADD COLUMN IF NOT EXISTS excluded_reason text;
ALTER TABLE public.li_abandonment_campaigns
  DROP CONSTRAINT IF EXISTS li_abandonment_campaigns_excluded_reason_check,
  ADD CONSTRAINT li_abandonment_campaigns_excluded_reason_check CHECK (excluded_reason IS NULL OR excluded_reason IN ('recent_contact', 'bought'));
COMMENT ON COLUMN public.li_abandonment_campaigns.excluded_reason IS
  'Por que saiu do fluxo (flow_status = excluded): recent_contact = já recebeu mensagem do fluxo há pouco; bought = já tinha comprado.';

-- os pulados até hoje vieram todos da regra "já contatado" do abandonment-processor
UPDATE public.li_abandonment_campaigns SET excluded_reason = 'recent_contact'
WHERE flow_status = 'excluded' AND excluded_reason IS NULL;

CREATE OR REPLACE FUNCTION public.refresh_abandonment_recovery()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_count integer := 0;
BEGIN
  -- 1) comprou DEPOIS do abandono (até 7 dias): recuperado
  WITH hit AS (
    SELECT a.id AS a_id, a.tenant_id, o.id AS order_id, o.order_number, o.created_at_remote AS ordered_at,
           lower(btrim(o.raw_json->'cliente'->>'email')) AS email,
           COALESCE(public.try_numeric(o.totals_json->>'total'), 0) AS total,
           (SELECT s.flow_campaign_id FROM public.abandonment_flow_sends s
             WHERE s.abandonment_id = a.id AND s.channel = 'email' AND s.status = 'sent' AND s.sent_at <= o.created_at_remote
             ORDER BY s.sent_at DESC LIMIT 1) AS flow_campaign_id,
           EXISTS (SELECT 1 FROM public.abandonment_flow_sends s
             WHERE s.abandonment_id = a.id AND s.status = 'sent' AND s.sent_at <= o.created_at_remote) AS ours
    FROM public.li_abandonment_campaigns a
    CROSS JOIN LATERAL (
      SELECT o.*
      FROM public.li_orders o
      WHERE o.tenant_id = a.tenant_id
        AND o.created_at_remote >= a.event_at
        AND o.created_at_remote <= a.event_at + interval '7 days'
        AND COALESCE(o.status_id, 0) NOT IN (7, 8, 16, 1020)
        AND (
             (a.recipient_email IS NOT NULL AND lower(btrim(o.raw_json->'cliente'->>'email')) = lower(btrim(a.recipient_email)))
          OR (a.client_id IS NOT NULL AND o.raw_json->'cliente'->>'id' = a.client_id::text)
          OR (a.recipient_phone IS NOT NULL AND public.customer_key(NULL, a.recipient_phone) IN (
                public.customer_key(NULL, o.raw_json->'cliente'->>'telefone_celular'),
                public.customer_key(NULL, o.raw_json->'cliente'->>'telefone_principal')))
        )
      ORDER BY o.created_at_remote
      LIMIT 1
    ) o
    WHERE a.flow_status IN ('open', 'done', 'expired') AND a.event_at IS NOT NULL
      AND a.event_at >= now() - interval '30 days'
      AND (a.recipient_email IS NOT NULL OR a.client_id IS NOT NULL OR a.recipient_phone IS NOT NULL)
  ), upd AS (
    UPDATE public.li_abandonment_campaigns a
    SET flow_status = 'recovered', recovered_at = h.ordered_at, recovered_order_id = h.order_id, recovered_total = h.total,
        recovered_via = CASE WHEN h.ours THEN 'ours' ELSE 'other' END, excluded_reason = NULL
    FROM hit h WHERE a.id = h.a_id
    RETURNING a.id
  ), conv AS (
    INSERT INTO public.email_campaign_conversions
      (tenant_id, campaign_id, platform, order_id, order_number, customer_email, order_total, ordered_at, attribution_type, touch_at)
    SELECT h.tenant_id, h.flow_campaign_id, 'loja_integrada', h.order_id, h.order_number, h.email, h.total, h.ordered_at, 'recovery', h.ordered_at
    FROM hit h WHERE h.ours AND h.flow_campaign_id IS NOT NULL
    ON CONFLICT (tenant_id, platform, order_id) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_count FROM upd;

  -- 2) JÁ TINHA comprado (N dias antes do abandono) ou comprou pelo Bling: sai do fluxo sem contar como recuperação.
  --    Comando separado de propósito: CTEs que alteram dados no mesmo comando não enxergam as mudanças umas das outras.
  UPDATE public.li_abandonment_campaigns a
  SET flow_status = 'excluded', excluded_reason = 'bought'
  FROM public.abandonment_flows f
  WHERE f.tenant_id = a.tenant_id AND f.kind = a.kind
    AND a.kind IN ('cart', 'browse')
    AND a.flow_status = 'open'
    AND f.skip_recent_buyer_days > 0
    AND a.event_at IS NOT NULL AND a.event_at >= now() - interval '30 days'
    AND (a.recipient_email IS NOT NULL OR a.client_id IS NOT NULL OR a.recipient_phone IS NOT NULL)
    AND (
      EXISTS (
        SELECT 1 FROM public.li_orders o
        WHERE o.tenant_id = a.tenant_id
          AND o.created_at_remote < a.event_at
          AND o.created_at_remote >= a.event_at - make_interval(days => f.skip_recent_buyer_days)
          AND COALESCE(o.status_id, 0) NOT IN (7, 8, 16, 1020)
          AND (
               (a.recipient_email IS NOT NULL AND lower(btrim(o.raw_json->'cliente'->>'email')) = lower(btrim(a.recipient_email)))
            OR (a.client_id IS NOT NULL AND o.raw_json->'cliente'->>'id' = a.client_id::text)
            OR (a.recipient_phone IS NOT NULL AND public.customer_key(NULL, a.recipient_phone) IN (
                  public.customer_key(NULL, o.raw_json->'cliente'->>'telefone_celular'),
                  public.customer_key(NULL, o.raw_json->'cliente'->>'telefone_principal')))
          )
      )
      OR EXISTS (
        -- Bling guarda só a data (00:00): conta o dia do abandono e os N dias anteriores
        SELECT 1 FROM public.bling_orders b
        WHERE b.tenant_id = a.tenant_id
          AND b.data_criacao > a.event_at - make_interval(days => f.skip_recent_buyer_days + 1)
          AND public.bling_status_is_sale(b.integration_id, b.situacao_id)
          AND NOT public.bling_order_is_li_copy(b.tenant_id, b.numero_loja)
          AND (
               (a.recipient_email IS NOT NULL AND lower(btrim(b.cliente_email)) = lower(btrim(a.recipient_email)))
            OR public.br_phone_match_key(a.recipient_phone) = public.br_phone_match_key(b.cliente_telefone)
          )
      )
    );

  RETURN v_count;
END;
$function$;
