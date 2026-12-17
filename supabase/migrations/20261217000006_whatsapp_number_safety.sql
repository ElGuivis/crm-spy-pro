-- Proteção do número de WhatsApp contra restrição (17/12/2026).
-- O WhatsApp derrubou o aparelho da UseChronic duas vezes (Evolution: stream error 401 conflict "device_removed",
-- 15/12 15:34:30 e 17/12 11:30:12; o celular ficou restrito por 24 h). O que a investigação achou:
--   * a saída do número cresceu de ~0 (antes de 10/11) para ~445 mensagens/semana, ~300 delas para quem NUNCA escreveu
--     para a loja; aniversário = ~21/dia, 100% para desconhecidos, 1,5% de resposta e 1 cupom usado em 1.020;
--   * 15/12: 6 avisos de pedido em 4 s (ainda sem ritmo) e o aparelho caiu 1 s depois;
--   * 16/12: religado às 16:55 e 85 mensagens em ~7 h (o atrasado da queda); 17/12: aniversário a cada 20 min para
--     desconhecidos e o aparelho caiu 2 s depois do 10º.
-- O que muda em claim_whatsapp_send_slot (todas as automações que mandam WhatsApp ao cliente já passam por ela):
--   * tipo da mensagem (p_kind): 'transactional' (aviso de pedido, cashback ganho), 'reminder' (carrinho, lembrete de
--     pedido não pago, lembrete de cashback) e 'promo' (aniversário, reativação). Tipo desconhecido = 'promo'.
--   * limite por número e por dia (Brasília): reminder+promo até marketing_daily_cap (25); promo até promo_daily_cap (8).
--   * intervalo: transactional ~30 s; reminder/promo ~90 s; com variação de -30% a +30%.
--   * RECUPERAÇÃO: número que volta depois de 1 h+ fora (down_since) fica 72 h só com transactional, a cada ~3 min.
--     Reminder/promo esperam (o carrinho descarta etapa velha sozinho; aniversário do dia não sai).
-- Sem a vez = a automação espera a próxima rodada (não é falha), como antes.

ALTER TABLE public.whatsapp_send_pace
  ADD COLUMN IF NOT EXISTS down_since          timestamptz,
  ADD COLUMN IF NOT EXISTS recovery_until      timestamptz,
  ADD COLUMN IF NOT EXISTS day                 date,
  ADD COLUMN IF NOT EXISTS day_marketing       integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS day_promo           integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS marketing_daily_cap integer NOT NULL DEFAULT 25,
  ADD COLUMN IF NOT EXISTS promo_daily_cap     integer NOT NULL DEFAULT 8;

COMMENT ON COLUMN public.whatsapp_send_pace.down_since IS 'Desde quando a integração está fora de connected (gatilho em integrations).';
COMMENT ON COLUMN public.whatsapp_send_pace.recovery_until IS 'Até quando o número está em recuperação depois de uma queda: só mensagens transacionais, devagar.';
COMMENT ON COLUMN public.whatsapp_send_pace.marketing_daily_cap IS 'Máximo de lembretes+promoções por dia (Brasília) neste número.';
COMMENT ON COLUMN public.whatsapp_send_pace.promo_daily_cap IS 'Máximo de promoções (aniversário, reativação) por dia (Brasília) neste número.';

-- a assinatura muda (ganha p_kind): as funções publicadas chamam só com p_instance e caem no padrão 'promo'
DROP FUNCTION IF EXISTS public.claim_whatsapp_send_slot(text);

CREATE FUNCTION public.claim_whatsapp_send_slot(p_instance text, p_kind text DEFAULT 'promo')
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
$$;
REVOKE EXECUTE ON FUNCTION public.claim_whatsapp_send_slot(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_whatsapp_send_slot(text, text) TO service_role;

-- Integração do número muda de status:
--   * sai de connected  -> marca down_since (se ainda não tinha);
--   * volta a connected -> 2 min de folga + 2 h de aquecimento (como antes) e, se ficou 1 h+ fora, 72 h de recuperação.
-- Queda curta (Evolution reiniciando, "connecting" por minutos) não entra em recuperação.
CREATE OR REPLACE FUNCTION public.whatsapp_pace_on_reconnect()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inst text := coalesce(NEW.metadata->>'instanceName', NEW.metadata->>'instance_name');
BEGIN
  IF NEW.type IS DISTINCT FROM 'evolution_whatsapp' OR coalesce(v_inst, '') = '' THEN RETURN NEW; END IF;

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

-- Números que JÁ estão fora agora (ex.: UseChronic desde 17/12 11:30): contam como fora há 1 h+, então religar = recuperação.
INSERT INTO public.whatsapp_send_pace (instance_name, down_since)
SELECT DISTINCT coalesce(i.metadata->>'instanceName', i.metadata->>'instance_name'), now() - interval '1 hour'
  FROM public.integrations i
 WHERE i.type = 'evolution_whatsapp' AND i.status IS DISTINCT FROM 'connected'
   AND coalesce(i.metadata->>'instanceName', i.metadata->>'instance_name', '') <> ''
ON CONFLICT (instance_name) DO UPDATE
  SET down_since = coalesce(public.whatsapp_send_pace.down_since, EXCLUDED.down_since), updated_at = now();

NOTIFY pgrst, 'reload schema';
