-- Origem das vendas (aba do Dashboard, 03/12/2026)
-- A Loja Integrada guarda no pedido SÓ `raw_json.utm_campaign` (sem source/medium/gclid) e começou a gravar em 12/11/2026
-- na Use Chronic. Cada venda paga recebe UM canal, nesta ordem de confiança:
--   1) cupom pessoal emitido pelo CRM (generated_coupons.origin_type)            -> evidência 'cupom'
--   2) etiqueta do link (utm_campaign): Google Ads (id), GoogleMerchant, crm-*... -> evidência 'link'
--   3) mensagem nossa (customer_touches) ou conversa iniciada pelo cliente no WhatsApp nos 15 dias antes -> 'mensagem' (provável)
--   4) cupom da loja sem origem no CRM (PRIMEIRACOMPRA...)                         -> 'cupom_loja'
--   5) nada                                                                       -> 'sem_rastro'
-- Os links das automações saem marcados por `_shared/store-link-utm.ts` (crm-aniversario, crm-cashback, crm-cashback-lembrete,
-- crm-reativacao, crm-disparo-<nome>, *-abandonad*-crm); os links que o lojista posta à mão saem do gerador da aba
-- (instagram-*, whatsapp-*, google-perfil-*). Receita = mesma regra do dashboard (li_status_is_sale + totals_json.total).

-- DDD + 8 últimos dígitos: o mesmo celular com e sem o 9 e com ou sem 55 dá a mesma chave
CREATE OR REPLACE FUNCTION public.br_phone_match_key(_phone text)
RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET search_path = public
AS $$
  SELECT CASE WHEN length(d) BETWEEN 10 AND 11 THEN left(d, 2) || right(d, 8) END
  FROM (
    SELECT CASE WHEN length(x) >= 12 AND x LIKE '55%' THEN substr(x, 3) ELSE x END AS d
    FROM (SELECT regexp_replace(regexp_replace(coalesce(_phone, ''), '\D', '', 'g'), '^0+', '') AS x) a
  ) b
$$;

CREATE OR REPLACE FUNCTION public.get_sales_origin(_tenant_id uuid, _days int DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
SET "TimeZone" = 'America/Sao_Paulo'
AS $$
DECLARE
  _d int := least(greatest(coalesce(_days, 30), 1), 365);
  _since timestamptz;
  _result jsonb;
BEGIN
  IF NOT public.caller_has_tenant(_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  _since := date_trunc('day', now()) - make_interval(days => _d - 1);

  WITH ord AS MATERIALIZED (
    SELECT o.id, o.order_number, o.created_at_remote AS at,
           coalesce((o.totals_json->>'total')::numeric, 0) AS revenue,
           nullif(btrim(o.raw_json->>'utm_campaign'), '') AS utm,
           nullif(upper(btrim(o.raw_json->'cupom_desconto'->>'codigo')), '') AS coupon,
           nullif(lower(btrim(coalesce(nullif(o.raw_json->>'cliente_email', ''), c.email, ''))), '') AS email,
           public.br_phone_match_key(coalesce(nullif(o.raw_json->>'cliente_telefone', ''), c.phone)) AS phone_key,
           nullif(split_part(btrim(coalesce(c.name, o.raw_json->>'cliente_nome', '')), ' ', 1), '') AS first_name
    FROM public.li_orders o
    LEFT JOIN public.li_customers c ON c.id = o.customer_id
    WHERE o.tenant_id = _tenant_id
      AND o.created_at_remote >= _since
      AND public.li_status_is_sale(o.status_name)
  ),
  touches AS MATERIALIZED (
    SELECT t.sent_at AS at, t.email, public.br_phone_match_key(t.phone) AS phone_key, t.channel AS via,
           CASE t.purpose
             WHEN 'birthday' THEN 'aniversario' WHEN 'cashback' THEN 'cashback' WHEN 'cashback_reminder' THEN 'cashback'
             WHEN 'reactivation' THEN 'reativacao' WHEN 'recovery' THEN 'recuperacao' WHEN 'welcome' THEN 'recuperacao'
             WHEN 'campaign' THEN 'email' WHEN 'bulk' THEN 'disparo'
           END AS channel
    FROM public.customer_touches t
    WHERE t.tenant_id = _tenant_id AND t.sent_at >= _since - interval '15 days' AND t.purpose <> 'order_status'
    UNION ALL
    -- conversa que o próprio cliente começou no WhatsApp (as respostas às automações já contam acima)
    SELECT cv.created_at, lower(ct.email), public.br_phone_match_key(ct.phone), 'whatsapp', 'atendimento'
    FROM public.conversations cv
    JOIN public.contacts ct ON ct.id = cv.contact_id
    WHERE cv.tenant_id = _tenant_id AND cv.source = 'organic' AND cv.created_at >= _since - interval '15 days'
  ),
  tagged AS (
    SELECT min(o.created_at_remote) AS at FROM public.li_orders o
    WHERE o.tenant_id = _tenant_id AND o.created_at_remote >= _since AND nullif(btrim(o.raw_json->>'utm_campaign'), '') IS NOT NULL
  ),
  coupons AS (
    SELECT DISTINCT ON (upper(g.coupon_code)) upper(g.coupon_code) AS code, g.origin_type
    FROM public.generated_coupons g
    WHERE g.tenant_id = _tenant_id AND upper(g.coupon_code) IN (SELECT coupon FROM ord WHERE coupon IS NOT NULL)
    ORDER BY upper(g.coupon_code), g.created_at DESC
  ),
  camps AS (
    SELECT DISTINCT ON (g.campaign_id::text) g.campaign_id::text AS id, g.name
    FROM public.google_ads_campaigns g
    WHERE g.tenant_id = _tenant_id
    ORDER BY g.campaign_id::text, g.synced_at DESC NULLS LAST
  ),
  mail AS (
    SELECT DISTINCT public.utm_slug(e.internal_name) AS slug
    FROM public.email_campaigns e
    WHERE e.tenant_id = _tenant_id AND coalesce(e.internal_name, '') <> ''
  ),
  enriched AS (
    SELECT o.*, cp.origin_type, lt.channel AS touch_channel, lt.via AS touch_via, lt.at AS touch_at,
           CASE
             WHEN o.utm IS NULL THEN NULL
             WHEN o.utm ~ '^\d{5,}' THEN 'google_ads'
             WHEN lower(o.utm) = 'googlemerchant' THEN 'google_shopping'
             WHEN lower(o.utm) LIKE 'crm-aniversario%' THEN 'aniversario'
             WHEN lower(o.utm) LIKE 'crm-cashback%' THEN 'cashback'
             WHEN lower(o.utm) LIKE 'crm-reativacao%' THEN 'reativacao'
             WHEN lower(o.utm) LIKE 'crm-disparo%' THEN 'disparo'
             WHEN lower(o.utm) ~ '-crm$' THEN 'recuperacao'
             WHEN lower(o.utm) ~ '^(carrinho|produto|pedido)-abandonad' THEN 'loja_automatica'
             WHEN lower(o.utm) IN (SELECT slug FROM mail) THEN 'email'
             WHEN lower(o.utm) LIKE 'instagram%' THEN 'instagram'
             WHEN lower(o.utm) LIKE 'whatsapp%' THEN 'whatsapp_link'
             WHEN lower(o.utm) LIKE 'google-perfil%' THEN 'google_perfil'
             ELSE 'outro_link'
           END AS link_channel,
           CASE cp.origin_type
             WHEN 'birthday' THEN 'aniversario' WHEN 'cashback' THEN 'cashback' WHEN 'reactivation' THEN 'reativacao'
             WHEN 'recovery' THEN 'recuperacao' WHEN 'welcome' THEN 'recuperacao' WHEN 'email_campaign' THEN 'email'
             WHEN 'loyalty' THEN 'fidelidade'
           END AS coupon_channel
    FROM ord o
    LEFT JOIN coupons cp ON cp.code = o.coupon
    LEFT JOIN LATERAL (
      SELECT t.channel, t.via, t.at
      FROM touches t
      WHERE t.at <= o.at AND t.at >= o.at - interval '15 days'
        AND ((o.email IS NOT NULL AND t.email = o.email) OR (o.phone_key IS NOT NULL AND t.phone_key = o.phone_key))
      ORDER BY t.at DESC
      LIMIT 1
    ) lt ON true
  ),
  cls AS (
    SELECT e.*,
           coalesce(e.coupon_channel, e.link_channel, e.touch_channel, CASE WHEN e.coupon IS NOT NULL THEN 'cupom_loja' END, 'sem_rastro') AS channel,
           CASE
             WHEN e.coupon_channel IS NOT NULL THEN 'cupom'
             WHEN e.link_channel IS NOT NULL THEN 'link'
             WHEN e.touch_channel IS NOT NULL THEN 'mensagem'
             WHEN e.coupon IS NOT NULL THEN 'cupom_loja'
             ELSE 'nenhum'
           END AS evidence
    FROM enriched e
  )
  SELECT jsonb_build_object(
    'days', _d,
    'since', _since::date,
    -- endereço da loja para o gerador de link com etiqueta da tela
    'store_url', (
      SELECT i.metadata->>'store_url' FROM public.integrations i
      WHERE i.tenant_id = _tenant_id AND i.type = 'loja_integrada' AND coalesce(i.metadata->>'store_url', '') <> ''
      ORDER BY i.created_at LIMIT 1
    ),
    -- 1º pedido do período (pago ou não) com etiqueta: antes dele a loja não gravava a origem (Use Chronic: 12/11/2026)
    'first_tagged_at', (SELECT min(t.at) FROM tagged t),
    'untagged_before_first', (SELECT count(*) FROM ord WHERE utm IS NULL AND at < (SELECT min(t.at) FROM tagged t)),
    'orders_total', (SELECT count(*) FROM cls),
    'revenue_total', (SELECT coalesce(sum(revenue), 0) FROM cls),
    -- certa = cupom do CRM ou link marcado; provável = só mensagem nossa antes; desconhecida = cupom da loja ou nada
    'confidence', (
      SELECT coalesce(jsonb_object_agg(s.lvl, jsonb_build_object('orders', s.n, 'revenue', s.rev)), '{}'::jsonb)
      FROM (
        SELECT CASE WHEN evidence IN ('cupom', 'link') THEN 'certa' WHEN evidence = 'mensagem' THEN 'provavel' ELSE 'desconhecida' END AS lvl,
               count(*) AS n, sum(revenue) AS rev
        FROM cls GROUP BY 1
      ) s
    ),
    'channels', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('channel', s.channel, 'orders', s.n, 'revenue', s.rev, 'certain', s.certain)
                                ORDER BY s.rev DESC, s.n DESC), '[]'::jsonb)
      FROM (
        SELECT channel, count(*) AS n, sum(revenue) AS rev, count(*) FILTER (WHERE evidence IN ('cupom', 'link')) AS certain
        FROM cls GROUP BY channel
      ) s
    ),
    'orders', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'number', x.order_number, 'at', x.at, 'revenue', x.revenue, 'first_name', x.first_name,
               'channel', x.channel, 'evidence', x.evidence, 'utm', x.utm, 'coupon', x.coupon, 'coupon_origin', x.origin_type,
               'google_campaign', (SELECT cm.name FROM camps cm WHERE cm.id = x.utm),
               'touch_channel', x.touch_channel, 'touch_via', x.touch_via, 'touch_at', x.touch_at
             ) ORDER BY x.at DESC), '[]'::jsonb)
      FROM (SELECT * FROM cls ORDER BY at DESC LIMIT 500) x
    )
  ) INTO _result;

  RETURN _result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_sales_origin(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_sales_origin(uuid, int) TO authenticated;

NOTIFY pgrst, 'reload schema';
