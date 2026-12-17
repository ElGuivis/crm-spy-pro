-- Aniversário por WhatsApp só para quem COMPROU nos últimos N meses (pedido do usuário em 17/12/2026).
-- Motivo: o número da UseChronic foi derrubado 2x (15 e 17/12) com ~21 mensagens de aniversário por dia para
-- quem nunca falou com a loja (1,5% de resposta; 1 cupom usado em 1.020). Dos 644 que receberam nos últimos 30 dias,
-- só 24 tinham comprado nos últimos 24 meses.
--
-- birthday_configs.whatsapp_buyers_months: NULL = todos os aniversariantes (comportamento antigo);
-- N = só quem tem venda (mesma regra do dashboard) nos últimos N meses recebe pelo WhatsApp.
-- Quem fica de fora recebe só pelo e-mail, se o e-mail da configuração estiver ligado; senão nada (sem cupom, sem token).
-- Configurações existentes ficam com 24 (padrão escolhido pelo usuário).

ALTER TABLE public.birthday_configs
  ADD COLUMN IF NOT EXISTS whatsapp_buyers_months integer DEFAULT 24;

ALTER TABLE public.birthday_configs
  DROP CONSTRAINT IF EXISTS birthday_configs_whatsapp_buyers_months_check;
ALTER TABLE public.birthday_configs
  ADD CONSTRAINT birthday_configs_whatsapp_buyers_months_check
  CHECK (whatsapp_buyers_months IS NULL OR whatsapp_buyers_months BETWEEN 1 AND 120);

COMMENT ON COLUMN public.birthday_configs.whatsapp_buyers_months IS
  'WhatsApp de aniversário só para quem comprou nos últimos N meses (NULL = todos). Padrão 24.';

-- Quem, numa lista de aniversariantes do dia, comprou desde p_since (usada pelo birthday-processor, só service_role).
-- Casa pelo cliente (li_orders.customer_id = li_customers.id; bling_orders.cliente_id = bling_customers.bling_id)
-- ou pelo e-mail do pedido (LI e Bling, a loja inteira). Venda = li_status_is_sale / bling_status_is_sale sem cópia da LI.
CREATE OR REPLACE FUNCTION public.birthday_recent_buyers(
  p_tenant_id uuid,
  p_since timestamptz,
  p_li_ids uuid[],
  p_bling_ids bigint[],
  p_emails text[]
) RETURNS TABLE(kind text, ref text)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT DISTINCT 'li'::text, o.customer_id::text
    FROM public.li_orders o
   WHERE o.customer_id = ANY(p_li_ids)
     AND o.tenant_id = p_tenant_id
     AND o.created_at_remote >= p_since
     AND public.li_status_is_sale(o.status_name)
  UNION
  SELECT DISTINCT 'email'::text, lower(btrim(o.raw_json->'cliente'->>'email'))
    FROM public.li_orders o
   WHERE o.tenant_id = p_tenant_id
     AND lower(btrim(o.raw_json->'cliente'->>'email')) = ANY(p_emails)
     AND o.created_at_remote >= p_since
     AND public.li_status_is_sale(o.status_name)
  UNION
  SELECT DISTINCT 'bling'::text, b.cliente_id::text
    FROM public.bling_orders b
   WHERE b.tenant_id = p_tenant_id
     AND b.cliente_id = ANY(p_bling_ids)
     AND b.data_criacao >= p_since
     AND public.bling_status_is_sale(b.integration_id, b.situacao_id::bigint)
     AND NOT public.bling_order_is_li_copy(b.tenant_id, b.numero_loja)
  UNION
  SELECT DISTINCT 'email'::text, lower(btrim(b.cliente_email))
    FROM public.bling_orders b
   WHERE b.tenant_id = p_tenant_id
     AND lower(btrim(b.cliente_email)) = ANY(p_emails)
     AND b.data_criacao >= p_since
     AND public.bling_status_is_sale(b.integration_id, b.situacao_id::bigint)
     AND NOT public.bling_order_is_li_copy(b.tenant_id, b.numero_loja)
$$;

REVOKE ALL ON FUNCTION public.birthday_recent_buyers(uuid, timestamptz, uuid[], bigint[], text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.birthday_recent_buyers(uuid, timestamptz, uuid[], bigint[], text[]) TO service_role;

-- Prévia para a tela: quantos aniversariantes (com data de nascimento) por ano entram em cada régua.
-- Por ano = cada aniversariante faz aniversário uma vez; "months" conta quem tem venda nos últimos N meses HOJE.
CREATE OR REPLACE FUNCTION public.get_birthday_buyers_preview(p_integration_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_tenant uuid;
  v_type text;
  v_result jsonb;
BEGIN
  SELECT i.tenant_id, i.type INTO v_tenant, v_type FROM public.integrations i WHERE i.id = p_integration_id;
  IF v_tenant IS NULL OR NOT public.caller_has_tenant(v_tenant) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_type = 'loja_integrada' THEN
    WITH c AS (
      SELECT lc.id, lower(btrim(lc.email)) AS em
        FROM public.li_customers lc
       WHERE lc.integration_id = p_integration_id
         AND coalesce(lc.raw_json->>'data_nascimento', '') <> ''
    ), sales AS (
      SELECT o.customer_id, lower(btrim(o.raw_json->'cliente'->>'email')) AS em, o.created_at_remote AS at
        FROM public.li_orders o
       WHERE o.tenant_id = v_tenant
         AND o.created_at_remote > now() - interval '120 months'
         AND public.li_status_is_sale(o.status_name)
    ), by_id AS (
      SELECT customer_id, max(at) AS lb FROM sales WHERE customer_id IS NOT NULL GROUP BY 1
    ), by_em AS (
      SELECT em, max(at) AS lb FROM sales WHERE coalesce(em, '') <> '' GROUP BY 1
    ), last_buy AS (
      SELECT c.id, greatest(bi.lb, be.lb) AS lb
        FROM c
        LEFT JOIN by_id bi ON bi.customer_id = c.id
        LEFT JOIN by_em be ON be.em = c.em AND coalesce(c.em, '') <> ''
    )
    SELECT jsonb_build_object(
      'with_birthday', count(*),
      'months', jsonb_build_object(
        '6',  count(*) FILTER (WHERE lb > now() - interval '6 months'),
        '12', count(*) FILTER (WHERE lb > now() - interval '12 months'),
        '24', count(*) FILTER (WHERE lb > now() - interval '24 months'),
        '36', count(*) FILTER (WHERE lb > now() - interval '36 months'),
        '48', count(*) FILTER (WHERE lb > now() - interval '48 months')))
      INTO v_result
      FROM last_buy;
  ELSIF v_type IN ('bling', 'bling_v3') THEN
    WITH c AS (
      SELECT bc.bling_id, lower(btrim(bc.email)) AS em
        FROM public.bling_customers bc
       WHERE bc.integration_id = p_integration_id
         AND bc.data_nascimento IS NOT NULL
    ), sales AS (
      SELECT b.cliente_id, lower(btrim(b.cliente_email)) AS em, b.data_criacao AS at
        FROM public.bling_orders b
       WHERE b.tenant_id = v_tenant
         AND b.data_criacao > now() - interval '120 months'
         AND public.bling_status_is_sale(b.integration_id, b.situacao_id::bigint)
         AND NOT public.bling_order_is_li_copy(b.tenant_id, b.numero_loja)
    ), by_id AS (
      SELECT cliente_id, max(at) AS lb FROM sales WHERE cliente_id IS NOT NULL GROUP BY 1
    ), by_em AS (
      SELECT em, max(at) AS lb FROM sales WHERE coalesce(em, '') <> '' GROUP BY 1
    ), last_buy AS (
      SELECT greatest(bi.lb, be.lb) AS lb
        FROM c
        LEFT JOIN by_id bi ON bi.cliente_id = c.bling_id
        LEFT JOIN by_em be ON be.em = c.em AND coalesce(c.em, '') <> ''
    )
    SELECT jsonb_build_object(
      'with_birthday', count(*),
      'months', jsonb_build_object(
        '6',  count(*) FILTER (WHERE lb > now() - interval '6 months'),
        '12', count(*) FILTER (WHERE lb > now() - interval '12 months'),
        '24', count(*) FILTER (WHERE lb > now() - interval '24 months'),
        '36', count(*) FILTER (WHERE lb > now() - interval '36 months'),
        '48', count(*) FILTER (WHERE lb > now() - interval '48 months')))
      INTO v_result
      FROM last_buy;
  ELSE
    v_result := jsonb_build_object('with_birthday', 0, 'months', '{}'::jsonb);
  END IF;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_birthday_buyers_preview(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_birthday_buyers_preview(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
