-- Auditoria das automações (15/12/2026): recuperação de abandono (refresh_abandonment_recovery).
-- A7: abandono marcado "recuperado" continuava assim depois que o pedido era cancelado/devolvido (receita falsa no funil).
--     Agora desfaz: volta a 'done' (não manda mais nada), limpa recovered_* e tira a conversão 'recovery'.
--     Na mesma rodada, se outra compra válida da pessoa estiver na janela, ela é que passa a contar.
-- A4: quem tem pedido PAGO e ainda NÃO ENTREGUE (até 45 dias antes do abandono) volta ao site para acompanhar
--     e virava "produto/carrinho abandonado" (9941, 9970). Sai do fluxo como 'bought' (mesma chave skip_recent_buyer_days).
-- A5: telefone casado com e sem o 9 do celular (DDD + 8 últimos dígitos). Chave nova embutível (sem SET search_path,
--     só funções do pg_catalog): roda por linha de li_orders a cada minuto (br_phone_match_key não é embutida).
-- Bling: o pedido vem sem e-mail/telefone (a API manda só o id do contato); "comprou no Bling" nunca achava
--     ninguém. Agora procura também no cadastro do cliente (bling_customers por cliente_id).

BEGIN;

CREATE OR REPLACE FUNCTION public.br_phone_loose_key(p text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE WHEN pg_catalog.length(d) BETWEEN 10 AND 11 THEN pg_catalog.left(d, 2) || pg_catalog.right(d, 8) END
  FROM (
    SELECT CASE WHEN pg_catalog.length(x) >= 12 AND x LIKE '55%' THEN pg_catalog.substr(x, 3) ELSE x END AS d
    FROM (SELECT pg_catalog.regexp_replace(pg_catalog.regexp_replace(COALESCE(p, ''), '\D', '', 'g'), '^0+', '') AS x) a
  ) b
$$;
COMMENT ON FUNCTION public.br_phone_loose_key(text) IS
  'DDD + 8 últimos dígitos (mesmo celular com/sem 55 e com/sem o 9). Igual a br_phone_match_key, mas embutível (sem SET search_path).';

CREATE OR REPLACE FUNCTION public.refresh_abandonment_recovery()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_count integer := 0;
BEGIN
  -- 0) "recuperado" por pedido que depois foi cancelado/devolvido: desfaz e tira a conversão
  WITH undone AS (
    UPDATE public.li_abandonment_campaigns a
    SET flow_status = 'done', recovered_at = NULL, recovered_order_id = NULL, recovered_total = NULL, recovered_via = NULL
    FROM public.li_orders o
    WHERE a.flow_status = 'recovered' AND o.id = a.recovered_order_id
      AND COALESCE(o.status_id, 0) IN (7, 8, 16, 1020)
    RETURNING a.tenant_id, o.id AS order_id
  )
  DELETE FROM public.email_campaign_conversions c
  USING undone u
  WHERE c.tenant_id = u.tenant_id AND c.platform = 'loja_integrada' AND c.order_id = u.order_id AND c.attribution_type = 'recovery';

  -- 1) comprou DEPOIS do abandono (até 7 dias): recuperado.
  --    Os pedidos do período são lidos UMA vez (o JSON do pedido é grande) e só depois comparados com cada abandono.
  WITH ord AS MATERIALIZED (
    SELECT o.id, o.tenant_id, o.order_number, o.created_at_remote,
           lower(btrim(o.raw_json->'cliente'->>'email')) AS email,
           o.raw_json->'cliente'->>'id' AS client_id,
           public.br_phone_loose_key(o.raw_json->'cliente'->>'telefone_celular') AS k1,
           public.br_phone_loose_key(o.raw_json->'cliente'->>'telefone_principal') AS k2,
           COALESCE(public.try_numeric(o.totals_json->>'total'), 0) AS total
    FROM public.li_orders o
    WHERE o.created_at_remote >= now() - interval '30 days'
      AND COALESCE(o.status_id, 0) NOT IN (7, 8, 16, 1020)
  ), hit AS (
    SELECT a.id AS a_id, a.tenant_id, o.id AS order_id, o.order_number, o.created_at_remote AS ordered_at, o.email, o.total,
           (SELECT s.flow_campaign_id FROM public.abandonment_flow_sends s
             WHERE s.abandonment_id = a.id AND s.channel = 'email' AND s.status = 'sent' AND s.sent_at <= o.created_at_remote
             ORDER BY s.sent_at DESC LIMIT 1) AS flow_campaign_id,
           EXISTS (SELECT 1 FROM public.abandonment_flow_sends s
             WHERE s.abandonment_id = a.id AND s.status = 'sent' AND s.sent_at <= o.created_at_remote) AS ours
    FROM public.li_abandonment_campaigns a
    CROSS JOIN LATERAL (
      SELECT o.*
      FROM ord o
      WHERE o.tenant_id = a.tenant_id
        AND o.created_at_remote >= a.event_at
        AND o.created_at_remote <= a.event_at + interval '7 days'
        AND (
             (a.recipient_email IS NOT NULL AND o.email = lower(btrim(a.recipient_email)))
          OR (a.client_id IS NOT NULL AND o.client_id = a.client_id::text)
          OR (a.recipient_phone IS NOT NULL AND public.br_phone_loose_key(a.recipient_phone) IN (o.k1, o.k2))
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

  -- 2) JÁ TINHA comprado (N dias antes do abandono), tem pedido pago ainda não entregue (até 45 dias antes; volta ao
  --    site para acompanhar o pedido) ou comprou pelo Bling: sai do fluxo sem contar como recuperação.
  --    Comando separado de propósito: CTEs que alteram dados no mesmo comando não enxergam as mudanças umas das outras.
  WITH win AS (
    SELECT GREATEST(45, COALESCE(max(skip_recent_buyer_days), 0)) AS days FROM public.abandonment_flows
  ), ord AS MATERIALIZED (
    SELECT o.tenant_id, o.created_at_remote,
           lower(btrim(o.raw_json->'cliente'->>'email')) AS email,
           o.raw_json->'cliente'->>'id' AS client_id,
           public.br_phone_loose_key(o.raw_json->'cliente'->>'telefone_celular') AS k1,
           public.br_phone_loose_key(o.raw_json->'cliente'->>'telefone_principal') AS k2,
           (public.li_status_is_sale(o.status_name) AND COALESCE(o.status_name, '') !~* '(entregue|retirado)') AS awaiting_delivery
    FROM public.li_orders o, win
    WHERE o.created_at_remote >= now() - interval '30 days' - make_interval(days => win.days)
      AND COALESCE(o.status_id, 0) NOT IN (7, 8, 16, 1020)
  )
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
        SELECT 1 FROM ord o
        WHERE o.tenant_id = a.tenant_id
          AND o.created_at_remote < a.event_at
          AND o.created_at_remote >= a.event_at - make_interval(days => GREATEST(45, f.skip_recent_buyer_days))
          AND (o.created_at_remote >= a.event_at - make_interval(days => f.skip_recent_buyer_days) OR o.awaiting_delivery)
          AND (
               (a.recipient_email IS NOT NULL AND o.email = lower(btrim(a.recipient_email)))
            OR (a.client_id IS NOT NULL AND o.client_id = a.client_id::text)
            OR (a.recipient_phone IS NOT NULL AND public.br_phone_loose_key(a.recipient_phone) IN (o.k1, o.k2))
          )
      )
      OR EXISTS (
        -- Bling guarda só a data (00:00): conta o dia do abandono e os N dias anteriores.
        -- O pedido do Bling vem sem e-mail/telefone (a API manda só contato.id): busca no cadastro do cliente.
        SELECT 1 FROM public.bling_orders b
        LEFT JOIN public.bling_customers c
          ON c.integration_id = b.integration_id AND c.bling_id = b.cliente_id
        WHERE b.tenant_id = a.tenant_id
          AND b.data_criacao > a.event_at - make_interval(days => f.skip_recent_buyer_days + 1)
          AND public.bling_status_is_sale(b.integration_id, b.situacao_id)
          AND NOT public.bling_order_is_li_copy(b.tenant_id, b.numero_loja)
          AND (
               (a.recipient_email IS NOT NULL
                AND lower(btrim(a.recipient_email)) IN (lower(btrim(b.cliente_email)), lower(btrim(c.email))))
            OR (a.recipient_phone IS NOT NULL
                AND public.br_phone_loose_key(a.recipient_phone) IN (
                      public.br_phone_loose_key(b.cliente_telefone),
                      public.br_phone_loose_key(c.celular),
                      public.br_phone_loose_key(c.telefone)))
          )
      )
    );

  RETURN v_count;
END;
$function$;

COMMIT;
