-- Ritmo do número de WhatsApp: devolver a vez quando nada saiu e dizer POR QUE a vez foi negada (auditoria de 18/12/2026).
--
-- 1) release_whatsapp_send_slot: aniversário, reativação e carrinho pegavam a vez ANTES de reservar, criar o cupom e conferir o
--    número; quando paravam ali (reserva repetida, cupom recusado, número sem WhatsApp) a vez e o limite do dia ficavam gastos
--    sem mensagem (o limite de promoções é só 8 por dia). Agora quem não enviou devolve. Seguro voltar next_slot_at para agora:
--    enquanto a vez estava reservada ninguém mais enviou por este número (a reserva nega todo mundo até next_slot_at).
-- 2) whatsapp_slot_block: a vez negada pode ser só o ritmo (volta em minutos), o limite do dia (só amanhã) ou a recuperação de
--    72 h. A fila (message_queue) devolvia tudo sem mudar next_retry_at: 50 lembretes presos no limite do dia ocupavam a rodada
--    inteira e um aviso de pedido novo não entrava. O aniversário parava a configuração inteira (inclusive quem só recebe e-mail).
-- 3) O gatilho de reconexão passa a valer também para integrações 'evolution_api' (o webhook aceita os dois tipos).

CREATE OR REPLACE FUNCTION public.release_whatsapp_send_slot(p_instance text, p_kind text DEFAULT 'promo')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_today date := (clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_kind  text := CASE WHEN p_kind IN ('transactional', 'reminder', 'promo') THEN p_kind ELSE 'promo' END;
BEGIN
  IF coalesce(p_instance, '') = '' THEN RETURN; END IF;
  UPDATE public.whatsapp_send_pace
     SET next_slot_at  = least(next_slot_at, clock_timestamp()),
         day_marketing = CASE WHEN day = v_today AND v_kind <> 'transactional' THEN greatest(day_marketing - 1, 0) ELSE day_marketing END,
         day_promo     = CASE WHEN day = v_today AND v_kind = 'promo' THEN greatest(day_promo - 1, 0) ELSE day_promo END,
         updated_at    = clock_timestamp()
   WHERE instance_name = p_instance;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.release_whatsapp_send_slot(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_whatsapp_send_slot(text, text) TO service_role;

-- {"reason": "recovery"|"cap"|"pace", "until": quando tentar de novo}. Sem linha = ritmo (null).
CREATE OR REPLACE FUNCTION public.whatsapp_slot_block(p_instance text, p_kind text DEFAULT 'promo')
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now      timestamptz := clock_timestamp();
  v_today    date := (clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_kind     text := CASE WHEN p_kind IN ('transactional', 'reminder', 'promo') THEN p_kind ELSE 'promo' END;
  v_tomorrow timestamptz := ((v_today + 1)::timestamp + interval '8 hours') AT TIME ZONE 'America/Sao_Paulo';
  v_row      public.whatsapp_send_pace%ROWTYPE;
BEGIN
  SELECT * INTO v_row FROM public.whatsapp_send_pace WHERE instance_name = p_instance;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_kind <> 'transactional' THEN
    IF v_row.recovery_until > v_now THEN
      RETURN jsonb_build_object('reason', 'recovery', 'until', v_row.recovery_until);
    END IF;
    IF v_row.day = v_today AND (v_row.day_marketing >= v_row.marketing_daily_cap
        OR (v_kind = 'promo' AND v_row.day_promo >= v_row.promo_daily_cap)) THEN
      RETURN jsonb_build_object('reason', 'cap', 'until', v_tomorrow);
    END IF;
  END IF;
  RETURN jsonb_build_object('reason', 'pace', 'until', greatest(v_row.next_slot_at, v_now));
END;
$$;
REVOKE EXECUTE ON FUNCTION public.whatsapp_slot_block(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_slot_block(text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.whatsapp_pace_on_reconnect()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inst text := coalesce(NEW.metadata->>'instanceName', NEW.metadata->>'instance_name');
BEGIN
  IF NEW.type NOT IN ('evolution_whatsapp', 'evolution_api') OR coalesce(v_inst, '') = '' THEN RETURN NEW; END IF;

  IF NEW.status = 'connected' AND OLD.status IS DISTINCT FROM 'connected' THEN
    INSERT INTO public.whatsapp_send_pace (instance_name, next_slot_at, warm_until)
    VALUES (v_inst, now() + interval '2 minutes', now() + interval '2 hours')
    ON CONFLICT (instance_name) DO UPDATE
      SET next_slot_at   = greatest(public.whatsapp_send_pace.next_slot_at, EXCLUDED.next_slot_at),
          warm_until     = EXCLUDED.warm_until,
          recovery_until = CASE WHEN public.whatsapp_send_pace.down_since < now() - interval '1 hour'
                                THEN greatest(coalesce(public.whatsapp_send_pace.recovery_until, now()), now() + interval '72 hours')
                                ELSE public.whatsapp_send_pace.recovery_until END,
          down_since     = NULL,
          updated_at     = now();
  ELSIF OLD.status = 'connected' AND NEW.status IS DISTINCT FROM 'connected' THEN
    INSERT INTO public.whatsapp_send_pace (instance_name, down_since) VALUES (v_inst, now())
    ON CONFLICT (instance_name) DO UPDATE
      SET down_since = coalesce(public.whatsapp_send_pace.down_since, now()), updated_at = now();
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW; -- nunca impede a gravação da integração
END;
$$;
REVOKE EXECUTE ON FUNCTION public.whatsapp_pace_on_reconnect() FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
