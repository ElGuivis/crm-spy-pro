-- WhatsApp e aniversário: melhorias da auditoria de 18/12/2026.
--
-- 1) Reserva de vagas para lembretes no limite diário do número (claim_whatsapp_send_slot).
--    Antes: lembretes (carrinho, pedido não pago, lembrete de cashback) e promoções (aniversário, reativação) disputavam
--    as mesmas `marketing_daily_cap` (25) vagas do dia; com 20 lembretes já enviados, as promoções podiam levar as 5
--    últimas e um carrinho abandonado à tarde ficava sem vaga, sendo que o carrinho é o que mais converte.
--    Agora a promoção só sai enquanto sobrarem mais de `reminder_reserve` (padrão 5) vagas no dia; o lembrete pode usar
--    todas. O resto da função é a versão em produção (20261217000006), copiada do banco em 18/12/2026.
-- 2) Índices da régua do aniversário (birthday_recent_buyers) no Bling: cliente e e-mail por loja. A Loja Integrada já
--    tinha (idx_li_orders_customer_id, idx_li_orders_email). Hoje o Bling tem poucos pedidos; é para quando crescer.

ALTER TABLE public.whatsapp_send_pace
  ADD COLUMN IF NOT EXISTS reminder_reserve integer NOT NULL DEFAULT 5;

COMMENT ON COLUMN public.whatsapp_send_pace.reminder_reserve IS
  'Vagas do limite diário (marketing_daily_cap) guardadas para lembretes: promoção só sai enquanto sobrarem mais que isso.';

CREATE OR REPLACE FUNCTION public.claim_whatsapp_send_slot(p_instance text, p_kind text DEFAULT 'promo'::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_now      timestamptz := clock_timestamp();
  v_today    date := (clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_kind     text := CASE WHEN p_kind IN ('transactional', 'reminder', 'promo') THEN p_kind ELSE 'promo' END;
  v_row      public.whatsapp_send_pace%ROWTYPE;
  v_warm     timestamptz;
  v_recovery boolean;
  v_mkt      integer;
  v_promo    integer;
  v_base     double precision;
BEGIN
  IF coalesce(p_instance, '') = '' THEN RETURN true; END IF;

  INSERT INTO public.whatsapp_send_pace (instance_name, next_slot_at) VALUES (p_instance, v_now)
  ON CONFLICT (instance_name) DO NOTHING;
  -- trava a linha: duas automações ao mesmo tempo no mesmo número, só uma leva a vez
  SELECT * INTO v_row FROM public.whatsapp_send_pace WHERE instance_name = p_instance FOR UPDATE;
  IF v_row.next_slot_at > v_now THEN RETURN false; END IF;

  v_recovery := v_row.recovery_until IS NOT NULL AND v_row.recovery_until > v_now;
  -- contagem do dia (Brasília): dia novo começa do zero
  v_mkt   := CASE WHEN v_row.day = v_today THEN v_row.day_marketing ELSE 0 END;
  v_promo := CASE WHEN v_row.day = v_today THEN v_row.day_promo ELSE 0 END;

  IF v_kind <> 'transactional' THEN
    IF v_recovery THEN RETURN false; END IF;
    IF v_mkt >= v_row.marketing_daily_cap THEN RETURN false; END IF;
    IF v_kind = 'promo' AND v_promo >= v_row.promo_daily_cap THEN RETURN false; END IF;
    -- as últimas vagas do dia ficam para lembretes (carrinho converte mais que aniversário/reativação)
    IF v_kind = 'promo' AND v_mkt >= v_row.marketing_daily_cap - greatest(coalesce(v_row.reminder_reserve, 0), 0) THEN
      RETURN false;
    END IF;
  END IF;

  v_warm := v_row.warm_until;
  IF v_row.last_sent_at IS NULL OR v_row.last_sent_at < v_now - interval '3 hours' THEN
    v_warm := greatest(coalesce(v_warm, v_now), v_now + interval '30 minutes');
  END IF;

  v_base := CASE
    WHEN v_recovery THEN 180
    WHEN v_warm > v_now THEN 90
    WHEN v_kind = 'transactional' THEN 30
    ELSE 90
  END;

  UPDATE public.whatsapp_send_pace
     SET next_slot_at  = v_now + make_interval(secs => v_base * (0.7 + random() * 0.6)),
         last_sent_at  = v_now,
         warm_until    = v_warm,
         day           = v_today,
         day_marketing = v_mkt + CASE WHEN v_kind <> 'transactional' THEN 1 ELSE 0 END,
         day_promo     = v_promo + CASE WHEN v_kind = 'promo' THEN 1 ELSE 0 END,
         updated_at    = v_now
   WHERE instance_name = p_instance;
  RETURN true;
END;
$function$;

-- mesmas permissões da versão anterior (CREATE OR REPLACE mantém, mas fica explícito)
REVOKE EXECUTE ON FUNCTION public.claim_whatsapp_send_slot(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_whatsapp_send_slot(text, text) TO service_role;

CREATE INDEX IF NOT EXISTS idx_bling_orders_tenant_cliente ON public.bling_orders (tenant_id, cliente_id);
CREATE INDEX IF NOT EXISTS idx_bling_orders_tenant_email ON public.bling_orders (tenant_id, lower(btrim(cliente_email)));

NOTIFY pgrst, 'reload schema';
