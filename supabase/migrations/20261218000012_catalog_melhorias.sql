-- Catálogo WhatsApp: melhorias da auditoria de 18/12/2026.
--
-- 1) claim_catalog_send_slot: a vez do catálogo no número da loja passa a ser RESERVADA de forma atômica.
--    Antes (whatsapp-send-catalog/pace.ts) a função lia whatsapp_send_pace, esperava e só DEPOIS gravava: dois envios
--    simultâneos no mesmo número liam a mesma linha e saíam juntos. Agora a linha é travada (FOR UPDATE), a próxima vez
--    do catálogo é calculada e gravada na mesma transação e a função devolve quantos ms esperar.
--    Regras mantidas: ~4 s entre fotos (±20%), ~10 s no aquecimento (warm_until) ou na recuperação (recovery_until);
--    cada reserva empurra next_slot_at (vez das automações) para vez + 30 s (90 s no aquecimento), sem adiantar o que já
--    estava marcado. last_sent_at passa a guardar o instante RESERVADO (a foto sai nesse instante, depois da espera).
--    p_gap_ms = 0 e p_warm_gap_ms = 0 só REGISTRA a saída (usado nas fotos extras do mesmo produto): não espera.
-- 2) Índice bling_products(tenant_id, codigo): get_catalog_products liga produto da LI ao Bling por SKU + loja
--    (JOIN bling_products bp ON bp.codigo = b.sku AND bp.tenant_id = b.tenant_id) e só existiam índices separados.

CREATE OR REPLACE FUNCTION public.claim_catalog_send_slot(
  p_instance      text,
  p_gap_ms        integer DEFAULT 4000,
  p_warm_gap_ms   integer DEFAULT 10000,
  p_hold_s        integer DEFAULT 30,
  p_hold_warm_s   integer DEFAULT 90,
  p_max_wait_ms   integer DEFAULT 60000
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now   timestamptz := clock_timestamp();
  v_row   public.whatsapp_send_pace%ROWTYPE;
  v_warm  boolean;
  v_gap   double precision;
  v_at    timestamptz;
  v_hold  double precision;
BEGIN
  IF coalesce(p_instance, '') = '' THEN RETURN 0; END IF;

  INSERT INTO public.whatsapp_send_pace (instance_name, next_slot_at) VALUES (p_instance, v_now)
  ON CONFLICT (instance_name) DO NOTHING;
  -- trava a linha: dois envios ao mesmo tempo no mesmo número entram um de cada vez
  SELECT * INTO v_row FROM public.whatsapp_send_pace WHERE instance_name = p_instance FOR UPDATE;

  v_warm := (v_row.warm_until IS NOT NULL AND v_row.warm_until > v_now)
         OR (v_row.recovery_until IS NOT NULL AND v_row.recovery_until > v_now);
  -- intervalo com variação de -20% a +20%
  v_gap := greatest(0, least(CASE WHEN v_warm THEN p_warm_gap_ms ELSE p_gap_ms END, 120000)) * (0.8 + random() * 0.4);

  v_at := CASE WHEN v_row.last_sent_at IS NULL THEN v_now
               ELSE greatest(v_now, v_row.last_sent_at + make_interval(secs => v_gap / 1000.0)) END;
  -- nunca espera mais do que o chamador pode (prazo da chamada)
  v_at := least(v_at, v_now + make_interval(secs => greatest(0, least(p_max_wait_ms, 120000)) / 1000.0));

  v_hold := CASE WHEN v_warm THEN p_hold_warm_s ELSE p_hold_s END;
  UPDATE public.whatsapp_send_pace
     SET last_sent_at = greatest(coalesce(last_sent_at, v_at), v_at),
         next_slot_at = greatest(next_slot_at, v_at + make_interval(secs => v_hold)),
         updated_at   = v_now
   WHERE instance_name = p_instance;

  RETURN ceil(extract(epoch FROM (v_at - v_now)) * 1000)::integer;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.claim_catalog_send_slot(text, integer, integer, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_catalog_send_slot(text, integer, integer, integer, integer, integer) TO service_role;

-- Sem CONCURRENTLY: a migration roda numa transação. A tabela é pequena (milhares de linhas); o bloqueio de escrita é breve.
CREATE INDEX IF NOT EXISTS idx_bling_products_tenant_codigo ON public.bling_products (tenant_id, codigo);

NOTIFY pgrst, 'reload schema';
