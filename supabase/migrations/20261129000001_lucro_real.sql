-- 29/11/2026 — Lucro real: aba "Lucro" do dashboard (DRE do mês + lucro de cada pedido).
--
-- A API da Loja Integrada NÃO informa a taxa do pagamento nem o valor do plano (spec OpenAPI oficial conferida;
-- `amount.fees` só existe em /v1/integration/sales, que é ENTRADA de pedido de hub de marketplace). O pedido traz a
-- forma de pagamento, o valor e as parcelas: a taxa sai de uma regra por forma de pagamento cadastrada na tela.
-- Plano da loja, aluguel, energia, internet, CRM, marketing... = custos fixos do mês (profit_fixed_costs).
--
-- Por pedido (mesmas regras de receita do dashboard: LI `li_status_is_sale`; Bling `bling_status_is_sale` e
-- NOT `bling_order_is_li_copy`, então o pedido da LI que também chega pelo Bling conta uma vez, pela LI):
--   custo do produto  = li_order_items.raw_json.preco_custo (custo no dia da venda) -> li_products.cost_price
--                       (Bling: bling_order_items.preco_custo -> bling_products.preco_custo)
--   taxa de pagamento = total x (taxa % + % por parcela extra quando a LOJA paga o parcelamento) + R$ fixo
--                       (cliente pagou juros = valor pago > total do pedido: a loja não paga o acréscimo)
--   frete pago        = etiqueta do Melhor Envio (me_shipments.price) -> custo por envio informado para a forma
--                       -> valor cobrado do cliente; retirada = 0; frete grátis sem etiqueta = custo médio informado
--   impostos          = % do faturamento; comissão da plataforma = % (só LI) ou taxa_comissao do Bling; embalagem = R$/pedido
-- Acesso: só dono/admin do tenant, só pelas RPCs (as tabelas de lucro não são expostas para leitura direta).

-- 1) Tabelas ------------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profit_settings (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  tax_percent numeric(6,3) NOT NULL DEFAULT 0 CHECK (tax_percent BETWEEN 0 AND 100),
  platform_fee_percent numeric(6,3) NOT NULL DEFAULT 0 CHECK (platform_fee_percent BETWEEN 0 AND 100),
  packaging_cost numeric(12,2) NOT NULL DEFAULT 0 CHECK (packaging_cost >= 0),
  free_shipping_cost numeric(12,2) NOT NULL DEFAULT 0 CHECK (free_shipping_cost >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);

CREATE TABLE IF NOT EXISTS public.profit_payment_fees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('li', 'bling')),
  method_code text NOT NULL CHECK (length(method_code) BETWEEN 1 AND 120),
  method_name text,
  fee_percent numeric(6,3) NOT NULL DEFAULT 0 CHECK (fee_percent BETWEEN 0 AND 100),
  fee_fixed numeric(12,2) NOT NULL DEFAULT 0 CHECK (fee_fixed >= 0),
  installment_percent numeric(6,3) NOT NULL DEFAULT 0 CHECK (installment_percent BETWEEN 0 AND 100),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_profit_payment_fees UNIQUE (tenant_id, source, method_code)
);

-- Linha presente = custo fixo por envio daquela forma; sem linha = regra padrão (etiqueta ME / valor cobrado).
CREATE TABLE IF NOT EXISTS public.profit_shipping_costs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('li', 'bling')),
  method_code text NOT NULL CHECK (length(method_code) BETWEEN 1 AND 120),
  method_name text,
  cost_per_shipment numeric(12,2) NOT NULL CHECK (cost_per_shipment >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_profit_shipping_costs UNIQUE (tenant_id, source, method_code)
);

-- Custo mensal recorrente vale de starts_on até ends_on (NULL = sem fim); "só este mês" = ends_on = starts_on.
-- Mudar o valor de um custo que vem de meses anteriores fecha a linha antiga no mês anterior e abre outra
-- (save_profit_fixed_cost): o lucro dos meses passados não muda.
CREATE TABLE IF NOT EXISTS public.profit_fixed_costs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  category text NOT NULL DEFAULT 'outros' CHECK (category IN (
    'aluguel', 'energia', 'internet', 'plano_loja', 'sistemas', 'marketing', 'pessoal', 'contador', 'impostos',
    'embalagens', 'outros')),
  amount numeric(12,2) NOT NULL CHECK (amount >= 0 AND amount < 100000000),
  recurring boolean NOT NULL DEFAULT true,
  starts_on date NOT NULL CHECK (extract(day FROM starts_on) = 1),
  ends_on date CHECK (ends_on IS NULL OR (extract(day FROM ends_on) = 1 AND ends_on >= starts_on)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  CONSTRAINT ck_profit_fixed_costs_one_off CHECK (recurring OR ends_on = starts_on)
);
CREATE INDEX IF NOT EXISTS idx_profit_fixed_costs_tenant_month ON public.profit_fixed_costs (tenant_id, starts_on);

-- Formas de pagamento do Bling (o pedido traz só parcelas[].formaPagamento.id). Preenchida no início de cada
-- sincronização completa de pedidos (_shared/bling-payment-methods.ts); taxas = as cadastradas na conta do Bling.
CREATE TABLE IF NOT EXISTS public.bling_formas_pagamento (
  integration_id uuid NOT NULL REFERENCES public.integrations(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  forma_id bigint NOT NULL,
  descricao text NOT NULL,
  tipo_pagamento integer,
  situacao integer,
  taxa_aliquota numeric(8,4) NOT NULL DEFAULT 0,
  taxa_valor numeric(12,2) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (integration_id, forma_id)
);
CREATE INDEX IF NOT EXISTS idx_bling_formas_pagamento_tenant ON public.bling_formas_pagamento (tenant_id);

ALTER TABLE public.profit_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profit_payment_fees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profit_shipping_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profit_fixed_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bling_formas_pagamento ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.profit_settings, public.profit_payment_fees, public.profit_shipping_costs,
  public.profit_fixed_costs, public.bling_formas_pagamento FROM anon, authenticated;
GRANT SELECT ON public.bling_formas_pagamento TO authenticated;
DROP POLICY IF EXISTS bling_formas_pagamento_select ON public.bling_formas_pagamento;
CREATE POLICY bling_formas_pagamento_select ON public.bling_formas_pagamento FOR SELECT TO authenticated
  USING (tenant_id = (SELECT public.get_user_tenant_id((SELECT auth.uid()))));

-- 2) Cálculo por pedido -------------------------------------------------------------------------------------
-- Nome legível da forma de pagamento da LI (o `nome` às vezes é só o gateway: "Pagali", "Appmax").
CREATE OR REPLACE FUNCTION public.profit_li_payment_label(_tipo text, _nome text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = public AS $$
  SELECT CASE
    WHEN _tipo IN ('creditCard', 'instantPayment', 'bankInvoice') THEN
      CASE _tipo WHEN 'creditCard' THEN 'Cartão de crédito' WHEN 'instantPayment' THEN 'Pix' ELSE 'Boleto' END
      || coalesce(' (' || nullif(btrim(regexp_replace(coalesce(_nome, ''), 'cart[aã]o|boleto( banc[aá]rio)?|pix', '', 'gi')), '') || ')', '')
    WHEN coalesce(_tipo, '') ~* 'entrega' OR coalesce(_nome, '') ~* 'entrega' THEN 'Pagamento na entrega'
    ELSE coalesce(nullif(btrim(_nome), ''), nullif(btrim(_tipo), ''), 'Outra forma')
  END
$$;

CREATE OR REPLACE FUNCTION public.profit_order_lines(_tenant_id uuid, _from timestamptz, _to timestamptz)
RETURNS TABLE (
  source text, order_id uuid, order_number text, ordered_at timestamptz, status text, customer text,
  revenue numeric, products_gross numeric, shipping_charged numeric, discount numeric,
  product_cost numeric, items integer, items_without_cost integer,
  payment_code text, payment_name text, installments integer, interest_paid_by_customer boolean,
  payment_fee numeric, payment_configured boolean,
  shipping_code text, shipping_name text, shipping_cost numeric, shipping_basis text,
  platform_fee numeric, tax numeric, packaging numeric, profit numeric
)
LANGUAGE sql STABLE
SET search_path = public
SET "TimeZone" = 'America/Sao_Paulo'
AS $$
WITH cfg AS (
  SELECT coalesce(s.tax_percent, 0) AS tax_pct, coalesce(s.platform_fee_percent, 0) AS plat_pct,
         coalesce(s.packaging_cost, 0) AS pack, coalesce(s.free_shipping_cost, 0) AS free_cost
  FROM (SELECT 1) AS one
  LEFT JOIN public.profit_settings s ON s.tenant_id = _tenant_id
),
li AS (
  SELECT o.id, o.integration_id, o.order_number, o.created_at_remote AS at, o.status_name,
         coalesce(nullif(o.raw_json->>'cliente_nome', ''), o.raw_json->'cliente'->>'nome') AS customer,
         coalesce((o.totals_json->>'total')::numeric, 0) AS revenue,
         coalesce((o.totals_json->>'subtotal')::numeric, 0) AS subtotal,
         coalesce((o.totals_json->>'shipping')::numeric, 0) AS ship_charged,
         coalesce((o.totals_json->>'discount')::numeric, 0) AS discount,
         CASE WHEN jsonb_typeof(o.raw_json->'pagamentos') = 'array' THEN o.raw_json->'pagamentos'->0 END AS pay,
         CASE WHEN jsonb_typeof(o.raw_json->'envios') = 'array' THEN o.raw_json->'envios'->0 END AS env
  FROM public.li_orders o
  WHERE o.tenant_id = _tenant_id
    AND o.created_at_remote >= _from AND o.created_at_remote < _to
    AND public.li_status_is_sale(o.status_name)
),
li_items AS (
  SELECT i.order_id,
         sum(i.qty * coalesce(c.unit_cost, 0)) AS cost,
         count(*)::int AS items,
         (count(*) FILTER (WHERE c.unit_cost IS NULL))::int AS missing
  FROM li
  JOIN public.li_order_items i ON i.order_id = li.id
  LEFT JOIN public.li_products p
    ON p.integration_id = li.integration_id AND p.loja_integrada_product_id = i.loja_integrada_product_id
  CROSS JOIN LATERAL (
    SELECT coalesce(nullif(nullif(i.raw_json->>'preco_custo', '')::numeric, 0), nullif(p.cost_price, 0)) AS unit_cost
  ) c
  GROUP BY i.order_id
),
li_base AS (
  SELECT li.*,
    CASE WHEN li.pay IS NULL THEN NULL
         ELSE coalesce(nullif(li.pay->'forma_pagamento'->>'codigo', ''), nullif(li.pay->>'pagamento_tipo', ''), 'desconhecido')
    END AS pay_code,
    public.profit_li_payment_label(li.pay->>'pagamento_tipo', li.pay->'forma_pagamento'->>'nome') AS pay_name,
    greatest(coalesce(nullif(li.pay->'parcelamento'->>'numero_parcelas', '')::int, 1), 1) AS inst,
    coalesce(nullif(li.pay->>'valor', '')::numeric, li.revenue) > li.revenue + 0.01 AS interest_customer,
    coalesce(nullif(li.env->'forma_envio'->>'code', ''), nullif(li.env->'forma_envio'->>'nome', '')) AS ship_code,
    -- No frete grátis a LI troca o `tipo` (transportadora) por "Frete Grátis".
    CASE WHEN coalesce(li.env->'forma_envio'->>'tipo', '') ~* 'gr[aá]tis'
         THEN nullif(li.env->'forma_envio'->>'nome', '') || ' (frete grátis)'
         ELSE nullif(concat_ws(' · ', nullif(li.env->'forma_envio'->>'nome', ''),
                CASE WHEN li.env->'forma_envio'->>'tipo' IS DISTINCT FROM li.env->'forma_envio'->>'nome'
                     THEN nullif(li.env->'forma_envio'->>'tipo', '') END), '')
    END AS ship_name,
    -- Etiqueta do Melhor Envio: pelo vínculo (li_order_id) ou, sem vínculo, pelo número do pedido na etiqueta
    -- (a loja compra etiqueta no ME até para pedido com checkout Enviali; nem toda etiqueta recente está vinculada).
    (SELECT sum(m.price) FROM public.me_shipments m
      WHERE (m.li_order_id = li.id
             OR (m.li_order_id IS NULL AND m.bling_order_id IS NULL AND m.tenant_id = _tenant_id
                 AND m.external_order_number = li.order_number))
        AND coalesce(m.status, '') NOT IN ('canceled', 'expired') AND m.price > 0) AS me_cost
  FROM li
),
li_lines AS (
  SELECT 'li'::text AS source, b.id AS order_id, b.order_number, b.at AS ordered_at, b.status_name AS status, b.customer,
         b.revenue, b.subtotal AS products_gross, b.ship_charged AS shipping_charged, b.discount,
         coalesce(it.cost, 0) AS product_cost, coalesce(it.items, 0) AS items,
         CASE WHEN it.order_id IS NULL THEN 1 ELSE it.missing END AS items_without_cost,
         b.pay_code AS payment_code, b.pay_name AS payment_name, b.inst AS installments,
         b.interest_customer AS interest_paid_by_customer,
         CASE WHEN b.pay_code IS NULL THEN 0
              ELSE round(b.revenue * (coalesce(pf.fee_percent, 0)
                     + CASE WHEN b.inst > 1 AND NOT b.interest_customer
                            THEN coalesce(pf.installment_percent, 0) * (b.inst - 1) ELSE 0 END) / 100
                     + coalesce(pf.fee_fixed, 0), 2)
         END AS payment_fee,
         (b.pay_code IS NULL OR pf.id IS NOT NULL) AS payment_configured,
         b.ship_code AS shipping_code, b.ship_name AS shipping_name,
         CASE WHEN b.me_cost IS NOT NULL THEN b.me_cost
              WHEN sc.id IS NOT NULL THEN sc.cost_per_shipment
              WHEN coalesce(b.ship_code, '') ~* 'retir' OR coalesce(b.ship_name, '') ~* 'retir' THEN 0
              WHEN b.ship_charged > 0 THEN b.ship_charged
              WHEN b.ship_code IS NULL THEN 0
              ELSE cfg.free_cost
         END AS shipping_cost,
         CASE WHEN b.me_cost IS NOT NULL THEN 'melhor_envio'
              WHEN sc.id IS NOT NULL THEN 'custo_informado'
              WHEN coalesce(b.ship_code, '') ~* 'retir' OR coalesce(b.ship_name, '') ~* 'retir' THEN 'retirada'
              WHEN b.ship_charged > 0 THEN 'cobrado'
              WHEN b.ship_code IS NULL THEN 'sem_frete'
              ELSE 'frete_gratis'
         END AS shipping_basis,
         round(b.revenue * cfg.plat_pct / 100, 2) AS platform_fee,
         round(b.revenue * cfg.tax_pct / 100, 2) AS tax,
         cfg.pack AS packaging
  FROM li_base b
  CROSS JOIN cfg
  LEFT JOIN li_items it ON it.order_id = b.id
  LEFT JOIN public.profit_payment_fees pf
    ON pf.tenant_id = _tenant_id AND pf.source = 'li' AND pf.method_code = b.pay_code
  LEFT JOIN public.profit_shipping_costs sc
    ON sc.tenant_id = _tenant_id AND sc.source = 'li' AND sc.method_code = b.ship_code
),
bl AS (
  SELECT o.id, o.integration_id, o.numero, o.data_criacao AS at, o.situacao_nome, o.cliente_nome,
         coalesce(o.valor_total, 0) AS revenue,
         coalesce(nullif(o.valor_produtos, 0), o.valor_total, 0) AS subtotal,
         coalesce(o.valor_frete, 0) AS ship_charged,
         coalesce(o.valor_desconto, 0) AS discount,
         coalesce(o.taxa_comissao, 0) AS commission,
         coalesce(o.custo_frete, 0) AS bling_ship_cost,
         CASE WHEN jsonb_typeof(o.parcelas) = 'array' THEN o.parcelas ELSE '[]'::jsonb END AS parcelas,
         coalesce(nullif(o.transportador_nome, ''), nullif(o.forma_envio, '')) AS ship_code
  FROM public.bling_orders o
  WHERE o.tenant_id = _tenant_id
    AND o.data_criacao >= _from AND o.data_criacao < _to
    AND public.bling_status_is_sale(o.integration_id, o.situacao_id)
    AND NOT public.bling_order_is_li_copy(o.tenant_id, o.numero_loja)
),
bl_items AS (
  SELECT i.order_id,
         sum(coalesce(i.quantidade, 0) * coalesce(c.unit_cost, 0)) AS cost,
         count(*)::int AS items,
         (count(*) FILTER (WHERE c.unit_cost IS NULL))::int AS missing
  FROM bl
  JOIN public.bling_order_items i ON i.order_id = bl.id
  LEFT JOIN public.bling_products p ON p.integration_id = bl.integration_id AND p.bling_id = i.produto_id
  CROSS JOIN LATERAL (SELECT coalesce(nullif(i.preco_custo, 0), nullif(p.preco_custo, 0)) AS unit_cost) c
  GROUP BY i.order_id
),
bl_pay AS (
  SELECT bl.id AS bl_order_id,
         (array_agg(x.code ORDER BY x.valor DESC))[1] AS code,
         (array_agg(x.name ORDER BY x.valor DESC))[1] AS name,
         count(*)::int AS parcelas,
         sum(x.fee) AS fee,
         bool_and(x.configured) AS configured
  FROM bl
  CROSS JOIN LATERAL jsonb_array_elements(bl.parcelas) AS p(j)
  CROSS JOIN LATERAL (
    SELECT p.j->'formaPagamento'->>'id' AS code, coalesce(nullif(p.j->>'valor', '')::numeric, 0) AS valor
  ) f
  LEFT JOIN public.profit_payment_fees pf
    ON pf.tenant_id = _tenant_id AND pf.source = 'bling' AND pf.method_code = f.code
  LEFT JOIN public.bling_formas_pagamento bf
    ON bf.integration_id = bl.integration_id AND bf.forma_id::text = f.code
  CROSS JOIN LATERAL (
    SELECT f.code, f.valor,
           coalesce(bf.descricao, pf.method_name, 'Forma de pagamento ' || coalesce(f.code, '?')) AS name,
           CASE WHEN pf.id IS NOT NULL THEN f.valor * pf.fee_percent / 100 + pf.fee_fixed
                WHEN coalesce(bf.taxa_aliquota, 0) > 0 OR coalesce(bf.taxa_valor, 0) > 0
                  THEN f.valor * bf.taxa_aliquota / 100 + bf.taxa_valor
                ELSE 0 END AS fee,
           (pf.id IS NOT NULL OR coalesce(bf.taxa_aliquota, 0) > 0 OR coalesce(bf.taxa_valor, 0) > 0) AS configured
  ) x
  GROUP BY bl.id
),
bl_lines AS (
  SELECT 'bling'::text AS source, bl.id AS order_id, bl.numero AS order_number, bl.at AS ordered_at,
         bl.situacao_nome AS status, bl.cliente_nome AS customer,
         bl.revenue, bl.subtotal AS products_gross, bl.ship_charged AS shipping_charged, bl.discount,
         coalesce(it.cost, 0) AS product_cost, coalesce(it.items, 0) AS items,
         CASE WHEN it.order_id IS NULL THEN 1 ELSE it.missing END AS items_without_cost,
         bp.code AS payment_code, bp.name AS payment_name, coalesce(bp.parcelas, 1) AS installments,
         false AS interest_paid_by_customer,
         round(coalesce(bp.fee, 0), 2) AS payment_fee, coalesce(bp.configured, true) AS payment_configured,
         bl.ship_code AS shipping_code, bl.ship_code AS shipping_name,
         CASE WHEN bl.bling_ship_cost > 0 THEN bl.bling_ship_cost
              WHEN me.cost IS NOT NULL THEN me.cost
              WHEN sc.id IS NOT NULL THEN sc.cost_per_shipment
              ELSE bl.ship_charged
         END AS shipping_cost,
         CASE WHEN bl.bling_ship_cost > 0 THEN 'bling'
              WHEN me.cost IS NOT NULL THEN 'melhor_envio'
              WHEN sc.id IS NOT NULL THEN 'custo_informado'
              WHEN bl.ship_charged > 0 THEN 'cobrado'
              ELSE 'sem_frete'
         END AS shipping_basis,
         bl.commission AS platform_fee,
         round(bl.revenue * cfg.tax_pct / 100, 2) AS tax,
         cfg.pack AS packaging
  FROM bl
  CROSS JOIN cfg
  LEFT JOIN bl_items it ON it.order_id = bl.id
  LEFT JOIN bl_pay bp ON bp.bl_order_id = bl.id
  LEFT JOIN LATERAL (
    SELECT sum(m.price) AS cost FROM public.me_shipments m
    WHERE m.bling_order_id = bl.id AND coalesce(m.status, '') NOT IN ('canceled', 'expired') AND m.price > 0
  ) me ON true
  LEFT JOIN public.profit_shipping_costs sc
    ON sc.tenant_id = _tenant_id AND sc.source = 'bling' AND sc.method_code = bl.ship_code
),
all_lines AS (
  SELECT * FROM li_lines
  UNION ALL
  SELECT * FROM bl_lines
)
SELECT a.*,
       round(a.revenue - a.product_cost - a.payment_fee - a.shipping_cost - a.platform_fee - a.tax - a.packaging, 2) AS profit
FROM all_lines a
$$;

-- 3) Relatório do mês (+ 5 meses anteriores para a evolução) ----------------------------------------------
CREATE OR REPLACE FUNCTION public.get_profit_report(_tenant_id uuid, _month date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public
SET "TimeZone" = 'America/Sao_Paulo'
AS $$
DECLARE
  _m date := date_trunc('month', coalesce(_month, current_date))::date;
  _from date := (date_trunc('month', coalesce(_month, current_date)) - interval '5 months')::date;
  _to date := (date_trunc('month', coalesce(_month, current_date)) + interval '1 month')::date;
  _now_m date := date_trunc('month', current_date)::date;
  _days int := extract(day FROM (date_trunc('month', coalesce(_month, current_date)) + interval '1 month' - interval '1 day'))::int;
  _result jsonb;
BEGIN
  IF NOT (public.caller_is_trusted() OR public.is_tenant_admin(auth.uid(), _tenant_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  WITH lines AS MATERIALIZED (
    SELECT l.*, date_trunc('month', l.ordered_at)::date AS m
    FROM public.profit_order_lines(_tenant_id, _from::timestamptz, _to::timestamptz) l
  ),
  months AS (
    SELECT gs::date AS m FROM generate_series(_from::timestamp, _m::timestamp, interval '1 month') gs
  ),
  fixed_m AS (
    SELECT mo.m, coalesce(sum(f.amount), 0) AS fixed_costs
    FROM months mo
    LEFT JOIN public.profit_fixed_costs f
      ON f.tenant_id = _tenant_id AND f.starts_on <= mo.m AND (f.ends_on IS NULL OR f.ends_on >= mo.m)
    GROUP BY mo.m
  ),
  agg AS (
    SELECT mo.m,
           count(l.order_id) AS orders,
           coalesce(sum(l.revenue), 0) AS revenue,
           coalesce(sum(l.products_gross), 0) AS products_gross,
           coalesce(sum(l.shipping_charged), 0) AS shipping_charged,
           coalesce(sum(l.discount), 0) AS discount,
           coalesce(sum(l.tax), 0) AS tax,
           coalesce(sum(l.product_cost), 0) AS product_cost,
           coalesce(sum(l.payment_fee), 0) AS payment_fees,
           coalesce(sum(l.shipping_cost), 0) AS shipping_cost,
           coalesce(sum(l.platform_fee), 0) AS platform_fees,
           coalesce(sum(l.packaging), 0) AS packaging
    FROM months mo
    LEFT JOIN lines l ON l.m = mo.m
    GROUP BY mo.m
  ),
  month_rows AS (
    SELECT a.m, v.variable_costs, fx.fixed_costs, jsonb_build_object(
      'month', a.m,
      'orders', a.orders,
      'revenue', round(a.revenue, 2),
      'products_gross', round(a.products_gross, 2),
      'shipping_charged', round(a.shipping_charged, 2),
      'discount', round(a.discount, 2),
      'tax', round(a.tax, 2),
      'product_cost', round(a.product_cost, 2),
      'payment_fees', round(a.payment_fees, 2),
      'shipping_cost', round(a.shipping_cost, 2),
      'platform_fees', round(a.platform_fees, 2),
      'packaging', round(a.packaging, 2),
      'variable_costs', round(v.variable_costs, 2),
      'contribution', round(a.revenue - v.variable_costs, 2),
      'fixed_costs', round(fx.fixed_costs, 2),
      'net_profit', round(a.revenue - v.variable_costs - fx.fixed_costs, 2)
    ) AS j
    FROM agg a
    JOIN fixed_m fx ON fx.m = a.m
    CROSS JOIN LATERAL (
      SELECT a.tax + a.product_cost + a.payment_fees + a.shipping_cost + a.platform_fees + a.packaging AS variable_costs
    ) v
  ),
  pm_seen AS (
    SELECT l.source, l.payment_code AS code, max(l.payment_name) AS name, count(*) AS orders,
           sum(l.revenue) AS revenue, sum(l.payment_fee) AS fee, max(l.installments) AS max_inst
    FROM lines l WHERE l.payment_code IS NOT NULL
    GROUP BY l.source, l.payment_code
  ),
  pm AS (
    SELECT coalesce(s.source, r.source) AS source, coalesce(s.code, r.method_code) AS code,
           coalesce(s.name, r.method_name, r.method_code) AS name,
           coalesce(s.orders, 0) AS orders, coalesce(s.revenue, 0) AS revenue, coalesce(s.fee, 0) AS fee,
           coalesce(s.max_inst, 1) AS max_inst,
           r.id AS rule_id, r.fee_percent, r.fee_fixed, r.installment_percent
    FROM pm_seen s
    FULL JOIN (SELECT * FROM public.profit_payment_fees WHERE tenant_id = _tenant_id) r
      ON r.source = s.source AND r.method_code = s.code
  ),
  sm_seen AS (
    SELECT l.source, l.shipping_code AS code,
           coalesce(max(l.shipping_name) FILTER (WHERE l.shipping_name NOT LIKE '%(frete grátis)'), max(l.shipping_name)) AS name,
           count(*) AS orders,
           sum(l.shipping_charged) AS charged, sum(l.shipping_cost) AS cost,
           count(*) FILTER (WHERE l.shipping_charged = 0) AS free_orders,
           count(*) FILTER (WHERE l.shipping_basis = 'melhor_envio') AS me_orders
    FROM lines l WHERE l.shipping_code IS NOT NULL
    GROUP BY l.source, l.shipping_code
  ),
  sm AS (
    SELECT coalesce(s.source, r.source) AS source, coalesce(s.code, r.method_code) AS code,
           coalesce(s.name, r.method_name, r.method_code) AS name,
           coalesce(s.orders, 0) AS orders, coalesce(s.charged, 0) AS charged, coalesce(s.cost, 0) AS cost,
           coalesce(s.free_orders, 0) AS free_orders, coalesce(s.me_orders, 0) AS me_orders,
           r.cost_per_shipment AS rule_cost
    FROM sm_seen s
    FULL JOIN (SELECT * FROM public.profit_shipping_costs WHERE tenant_id = _tenant_id) r
      ON r.source = s.source AND r.method_code = s.code
  ),
  -- Itens vendidos no mês sem custo (mesma regra de custo de profit_order_lines): o que cadastrar na loja/Bling.
  missing AS (
    SELECT x.source, x.name, x.sku, sum(x.qty) AS qty, count(DISTINCT x.order_id) AS orders
    FROM (
      SELECT 'li'::text AS source, i.name, i.sku, i.qty::numeric AS qty, o.id AS order_id
      FROM public.li_orders o
      JOIN public.li_order_items i ON i.order_id = o.id
      LEFT JOIN public.li_products p
        ON p.integration_id = o.integration_id AND p.loja_integrada_product_id = i.loja_integrada_product_id
      WHERE o.tenant_id = _tenant_id AND o.created_at_remote >= _m AND o.created_at_remote < _to
        AND public.li_status_is_sale(o.status_name)
        AND coalesce(nullif(nullif(i.raw_json->>'preco_custo', '')::numeric, 0), nullif(p.cost_price, 0)) IS NULL
      UNION ALL
      SELECT 'bling'::text, i.produto_nome, i.sku, coalesce(i.quantidade, 0), o.id
      FROM public.bling_orders o
      JOIN public.bling_order_items i ON i.order_id = o.id
      LEFT JOIN public.bling_products p ON p.integration_id = o.integration_id AND p.bling_id = i.produto_id
      WHERE o.tenant_id = _tenant_id AND o.data_criacao >= _m AND o.data_criacao < _to
        AND public.bling_status_is_sale(o.integration_id, o.situacao_id)
        AND NOT public.bling_order_is_li_copy(o.tenant_id, o.numero_loja)
        AND coalesce(nullif(i.preco_custo, 0), nullif(p.preco_custo, 0)) IS NULL
    ) x
    GROUP BY x.source, x.name, x.sku
  )
  SELECT jsonb_build_object(
    'month', _m,
    'today', current_date,
    'days_in_month', _days,
    'days_elapsed', CASE WHEN _m = _now_m THEN extract(day FROM current_date)::int WHEN _m > _now_m THEN 0 ELSE _days END,
    'settings', (
      SELECT jsonb_build_object(
        'tax_percent', coalesce(s.tax_percent, 0), 'platform_fee_percent', coalesce(s.platform_fee_percent, 0),
        'packaging_cost', coalesce(s.packaging_cost, 0), 'free_shipping_cost', coalesce(s.free_shipping_cost, 0),
        'updated_at', s.updated_at)
      FROM (SELECT 1) AS one LEFT JOIN public.profit_settings s ON s.tenant_id = _tenant_id),
    'months', (SELECT jsonb_agg(mr.j ORDER BY mr.m) FROM month_rows mr),
    'fixed_costs', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'id', f.id, 'name', f.name, 'category', f.category, 'amount', f.amount, 'recurring', f.recurring,
        'starts_on', f.starts_on, 'ends_on', f.ends_on) ORDER BY f.amount DESC, f.name), '[]'::jsonb)
      FROM public.profit_fixed_costs f
      WHERE f.tenant_id = _tenant_id AND f.starts_on <= _m AND (f.ends_on IS NULL OR f.ends_on >= _m)),
    'payment_methods', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'source', pm.source, 'code', pm.code, 'name', pm.name, 'orders', pm.orders,
        'revenue', round(pm.revenue, 2), 'fee', round(pm.fee, 2), 'max_installments', pm.max_inst,
        'rule', CASE WHEN pm.rule_id IS NULL THEN NULL ELSE jsonb_build_object(
          'fee_percent', pm.fee_percent, 'fee_fixed', pm.fee_fixed, 'installment_percent', pm.installment_percent) END,
        'bling_default', (
          SELECT jsonb_build_object('fee_percent', bf.taxa_aliquota, 'fee_fixed', bf.taxa_valor)
          FROM public.bling_formas_pagamento bf
          WHERE pm.source = 'bling' AND bf.tenant_id = _tenant_id AND bf.forma_id::text = pm.code
            AND (bf.taxa_aliquota > 0 OR bf.taxa_valor > 0)
          LIMIT 1)
      ) ORDER BY pm.orders DESC, pm.name), '[]'::jsonb)
      FROM pm),
    'shipping_methods', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'source', sm.source, 'code', sm.code, 'name', sm.name, 'orders', sm.orders,
        'charged', round(sm.charged, 2), 'cost', round(sm.cost, 2), 'free_orders', sm.free_orders,
        'me_orders', sm.me_orders, 'rule_cost', sm.rule_cost
      ) ORDER BY sm.orders DESC, sm.name), '[]'::jsonb)
      FROM sm),
    'orders', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'source', x.source, 'id', x.order_id, 'number', x.order_number, 'date', x.ordered_at, 'status', x.status,
        'customer', x.customer, 'revenue', x.revenue, 'product_cost', round(x.product_cost, 2),
        'payment_fee', x.payment_fee, 'shipping_cost', x.shipping_cost, 'platform_fee', x.platform_fee,
        'tax', x.tax, 'packaging', x.packaging, 'profit', x.profit,
        'items', x.items, 'items_without_cost', x.items_without_cost,
        'payment_name', x.payment_name, 'installments', x.installments,
        'interest_paid_by_customer', x.interest_paid_by_customer, 'payment_configured', x.payment_configured,
        'shipping_name', x.shipping_name, 'shipping_basis', x.shipping_basis
      ) ORDER BY x.ordered_at DESC), '[]'::jsonb)
      FROM (SELECT * FROM lines WHERE m = _m ORDER BY ordered_at DESC LIMIT 400) x),
    'orders_total', (SELECT count(*) FROM lines WHERE m = _m),
    'missing_cost_products', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
        'source', mi.source, 'name', mi.name, 'sku', mi.sku, 'qty', mi.qty, 'orders', mi.orders
      ) ORDER BY mi.qty DESC, mi.name), '[]'::jsonb)
      FROM (SELECT * FROM missing ORDER BY qty DESC, name LIMIT 30) mi),
    'coverage', (
      SELECT jsonb_build_object(
        'items', coalesce(sum(l.items), 0),
        'items_without_cost', coalesce(sum(l.items_without_cost), 0),
        'orders_without_cost', count(*) FILTER (WHERE l.items_without_cost > 0),
        'revenue_without_cost', round(coalesce(sum(l.revenue) FILTER (WHERE l.items_without_cost > 0), 0), 2),
        'orders_payment_unconfigured', count(*) FILTER (WHERE NOT l.payment_configured),
        'orders_free_shipping_estimated', count(*) FILTER (WHERE l.shipping_basis = 'frete_gratis'))
      FROM lines l WHERE l.m = _m)
  ) INTO _result;

  RETURN _result;
END
$$;

-- 4) Gravação ---------------------------------------------------------------------------------------------
-- _payment_fees: [{source, code, name, fee_percent, fee_fixed, installment_percent}] (fee_percent null = apagar a regra)
-- _shipping_costs: [{source, code, name, cost_per_shipment}] (cost_per_shipment null = volta à regra padrão)
CREATE OR REPLACE FUNCTION public.save_profit_settings(
  _tenant_id uuid, _settings jsonb, _payment_fees jsonb DEFAULT '[]'::jsonb, _shipping_costs jsonb DEFAULT '[]'::jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r jsonb;
BEGIN
  IF NOT (public.caller_is_trusted() OR public.is_tenant_admin(auth.uid(), _tenant_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF _settings IS NOT NULL AND jsonb_typeof(_settings) = 'object' THEN
    INSERT INTO public.profit_settings AS ps
      (tenant_id, tax_percent, platform_fee_percent, packaging_cost, free_shipping_cost, updated_at, updated_by)
    VALUES (_tenant_id,
      coalesce(nullif(_settings->>'tax_percent', '')::numeric, 0),
      coalesce(nullif(_settings->>'platform_fee_percent', '')::numeric, 0),
      coalesce(nullif(_settings->>'packaging_cost', '')::numeric, 0),
      coalesce(nullif(_settings->>'free_shipping_cost', '')::numeric, 0),
      now(), auth.uid())
    ON CONFLICT (tenant_id) DO UPDATE SET
      tax_percent = EXCLUDED.tax_percent, platform_fee_percent = EXCLUDED.platform_fee_percent,
      packaging_cost = EXCLUDED.packaging_cost, free_shipping_cost = EXCLUDED.free_shipping_cost,
      updated_at = now(), updated_by = auth.uid();
  END IF;

  FOR r IN SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(_payment_fees) = 'array' THEN _payment_fees ELSE '[]'::jsonb END)
  LOOP
    IF coalesce(r->>'source', '') NOT IN ('li', 'bling') OR coalesce(r->>'code', '') = '' THEN
      RAISE EXCEPTION 'regra de taxa invalida' USING ERRCODE = '22023';
    END IF;
    IF nullif(r->>'fee_percent', '') IS NULL THEN
      DELETE FROM public.profit_payment_fees
      WHERE tenant_id = _tenant_id AND source = r->>'source' AND method_code = r->>'code';
    ELSE
      INSERT INTO public.profit_payment_fees AS pf
        (tenant_id, source, method_code, method_name, fee_percent, fee_fixed, installment_percent, updated_at)
      VALUES (_tenant_id, r->>'source', r->>'code', nullif(r->>'name', ''),
        (r->>'fee_percent')::numeric,
        coalesce(nullif(r->>'fee_fixed', '')::numeric, 0),
        coalesce(nullif(r->>'installment_percent', '')::numeric, 0),
        now())
      ON CONFLICT (tenant_id, source, method_code) DO UPDATE SET
        method_name = coalesce(EXCLUDED.method_name, pf.method_name), fee_percent = EXCLUDED.fee_percent,
        fee_fixed = EXCLUDED.fee_fixed, installment_percent = EXCLUDED.installment_percent, updated_at = now();
    END IF;
  END LOOP;

  FOR r IN SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(_shipping_costs) = 'array' THEN _shipping_costs ELSE '[]'::jsonb END)
  LOOP
    IF coalesce(r->>'source', '') NOT IN ('li', 'bling') OR coalesce(r->>'code', '') = '' THEN
      RAISE EXCEPTION 'regra de frete invalida' USING ERRCODE = '22023';
    END IF;
    IF nullif(r->>'cost_per_shipment', '') IS NULL THEN
      DELETE FROM public.profit_shipping_costs
      WHERE tenant_id = _tenant_id AND source = r->>'source' AND method_code = r->>'code';
    ELSE
      INSERT INTO public.profit_shipping_costs AS sc
        (tenant_id, source, method_code, method_name, cost_per_shipment, updated_at)
      VALUES (_tenant_id, r->>'source', r->>'code', nullif(r->>'name', ''), (r->>'cost_per_shipment')::numeric, now())
      ON CONFLICT (tenant_id, source, method_code) DO UPDATE SET
        method_name = coalesce(EXCLUDED.method_name, sc.method_name),
        cost_per_shipment = EXCLUDED.cost_per_shipment, updated_at = now();
    END IF;
  END LOOP;
END
$$;

-- Cria (_id nulo) ou altera um custo fixo a partir do mês _month. Devolve o id da linha que vale no mês.
CREATE OR REPLACE FUNCTION public.save_profit_fixed_cost(
  _tenant_id uuid, _month date, _name text, _category text, _amount numeric, _recurring boolean, _id uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _m date := date_trunc('month', _month)::date;
  _rec boolean := coalesce(_recurring, true);
  _cat text := coalesce(nullif(_category, ''), 'outros');
  _row public.profit_fixed_costs%ROWTYPE;
  _new_id uuid;
BEGIN
  IF NOT (public.caller_is_trusted() OR public.is_tenant_admin(auth.uid(), _tenant_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _m IS NULL OR _amount IS NULL THEN
    RAISE EXCEPTION 'mes e valor sao obrigatorios' USING ERRCODE = '22023';
  END IF;
  _name := btrim(coalesce(_name, ''));

  IF _id IS NULL THEN
    INSERT INTO public.profit_fixed_costs (tenant_id, name, category, amount, recurring, starts_on, ends_on, created_by)
    VALUES (_tenant_id, _name, _cat, _amount, _rec, _m, CASE WHEN _rec THEN NULL ELSE _m END, auth.uid())
    RETURNING id INTO _new_id;
    RETURN _new_id;
  END IF;

  SELECT * INTO _row FROM public.profit_fixed_costs WHERE id = _id AND tenant_id = _tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'custo nao encontrado' USING ERRCODE = 'P0002';
  END IF;
  IF _row.starts_on > _m OR (_row.ends_on IS NOT NULL AND _row.ends_on < _m) THEN
    RAISE EXCEPTION 'custo nao vale neste mes' USING ERRCODE = '22023';
  END IF;

  -- Começou neste mês, ou só mudou nome/categoria: altera a própria linha.
  IF _row.starts_on = _m OR (_row.amount = _amount AND _row.recurring = _rec) THEN
    UPDATE public.profit_fixed_costs SET
      name = _name, category = _cat, amount = _amount, recurring = _rec,
      ends_on = CASE WHEN NOT _rec THEN _m WHEN _row.recurring THEN _row.ends_on ELSE NULL END,
      updated_at = now()
    WHERE id = _id;
    RETURN _id;
  END IF;

  -- Vinha de meses anteriores e mudou valor/tipo: a linha antiga vale até o mês passado e a nova começa neste mês.
  UPDATE public.profit_fixed_costs SET ends_on = (_m - interval '1 month')::date, updated_at = now() WHERE id = _id;
  INSERT INTO public.profit_fixed_costs (tenant_id, name, category, amount, recurring, starts_on, ends_on, created_by)
  VALUES (_tenant_id, _name, _cat, _amount, _rec, _m, CASE WHEN _rec THEN _row.ends_on ELSE _m END, auth.uid())
  RETURNING id INTO _new_id;
  RETURN _new_id;
END
$$;

-- Tira um custo fixo a partir do mês _month: se começou neste mês (ou depois) apaga; se vinha de antes, deixa de
-- valer a partir deste mês (os meses anteriores continuam com ele).
CREATE OR REPLACE FUNCTION public.remove_profit_fixed_cost(_tenant_id uuid, _id uuid, _month date)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _m date := date_trunc('month', _month)::date;
  _row public.profit_fixed_costs%ROWTYPE;
BEGIN
  IF NOT (public.caller_is_trusted() OR public.is_tenant_admin(auth.uid(), _tenant_id)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO _row FROM public.profit_fixed_costs WHERE id = _id AND tenant_id = _tenant_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF _row.starts_on >= _m THEN
    DELETE FROM public.profit_fixed_costs WHERE id = _id;
  ELSE
    UPDATE public.profit_fixed_costs
    SET ends_on = CASE WHEN _row.ends_on IS NOT NULL AND _row.ends_on < (_m - interval '1 month')::date
                       THEN _row.ends_on ELSE (_m - interval '1 month')::date END,
        updated_at = now()
    WHERE id = _id;
  END IF;
END
$$;

-- 5) Permissões -------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.profit_order_lines(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_profit_report(uuid, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_profit_settings(uuid, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.save_profit_fixed_cost(uuid, date, text, text, numeric, boolean, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_profit_fixed_cost(uuid, uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_profit_report(uuid, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_profit_settings(uuid, jsonb, jsonb, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_profit_fixed_cost(uuid, date, text, text, numeric, boolean, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_profit_fixed_cost(uuid, uuid, date) TO authenticated;

NOTIFY pgrst, 'reload schema';
