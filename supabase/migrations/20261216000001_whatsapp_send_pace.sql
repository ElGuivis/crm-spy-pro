-- Ritmo de envio por NÚMERO de WhatsApp (16/12/2026).
-- Pedido do usuário: com o número da UseChronic caído desde 15/12, ~30 mensagens ficaram seguradas (avisos de pedido,
-- carrinho, aniversário) e sairiam juntas ao reconectar (a fila de avisos manda até 50 por rodada sem pausa).
-- Agora toda automação que manda WhatsApp ao cliente pega a "vez" do número antes de enviar (claim_whatsapp_send_slot):
--   * normal: ~30 s entre mensagens no mesmo número, somando todas as automações;
--   * aquecimento ~90 s: 2 h depois de o número reconectar (gatilho em integrations) e 30 min depois de 3 h sem enviar
--     (ex.: abertura da janela às 8h com o que ficou da noite).
-- Sem a vez, a automação espera a próxima rodada (não é falha nem gasta tentativa).
-- Conversa/atendimento, botão de teste e disparo em massa (ritmo próprio) não passam por aqui.

CREATE TABLE IF NOT EXISTS public.whatsapp_send_pace (
  instance_name text PRIMARY KEY,
  next_slot_at  timestamptz NOT NULL DEFAULT now(),
  last_sent_at  timestamptz,
  warm_until    timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.whatsapp_send_pace ENABLE ROW LEVEL SECURITY; -- sem policies: só service_role
REVOKE ALL ON public.whatsapp_send_pace FROM anon, authenticated;
COMMENT ON TABLE public.whatsapp_send_pace IS 'Ritmo de envio por instância da Evolution: próxima vez livre e aquecimento depois de reconectar.';

CREATE OR REPLACE FUNCTION public.claim_whatsapp_send_slot(p_instance text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_now  timestamptz := clock_timestamp();
  v_row  public.whatsapp_send_pace%ROWTYPE;
  v_warm timestamptz;
  v_gap  double precision;
BEGIN
  IF coalesce(p_instance, '') = '' THEN RETURN true; END IF;

  INSERT INTO public.whatsapp_send_pace (instance_name, next_slot_at) VALUES (p_instance, v_now)
  ON CONFLICT (instance_name) DO NOTHING;
  -- trava a linha: duas automações ao mesmo tempo no mesmo número, só uma leva a vez
  SELECT * INTO v_row FROM public.whatsapp_send_pace WHERE instance_name = p_instance FOR UPDATE;
  IF v_row.next_slot_at > v_now THEN RETURN false; END IF;

  v_warm := v_row.warm_until;
  IF v_row.last_sent_at IS NULL OR v_row.last_sent_at < v_now - interval '3 hours' THEN
    v_warm := greatest(coalesce(v_warm, v_now), v_now + interval '30 minutes');
  END IF;
  -- intervalo com variação de ±20% (não sai em cadência fixa)
  v_gap := (CASE WHEN v_warm > v_now THEN 90 ELSE 30 END) * (0.8 + random() * 0.4);

  UPDATE public.whatsapp_send_pace
     SET next_slot_at = v_now + make_interval(secs => v_gap), last_sent_at = v_now, warm_until = v_warm, updated_at = v_now
   WHERE instance_name = p_instance;
  RETURN true;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.claim_whatsapp_send_slot(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_whatsapp_send_slot(text) TO service_role;

-- Número reconectado (status passa a 'connected'): 2 min de folga antes da 1ª mensagem e 2 h de aquecimento.
CREATE OR REPLACE FUNCTION public.whatsapp_pace_on_reconnect()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inst text := coalesce(NEW.metadata->>'instanceName', NEW.metadata->>'instance_name');
BEGIN
  IF NEW.type = 'evolution_whatsapp' AND NEW.status = 'connected' AND OLD.status IS DISTINCT FROM 'connected' AND coalesce(v_inst, '') <> '' THEN
    INSERT INTO public.whatsapp_send_pace (instance_name, next_slot_at, warm_until)
    VALUES (v_inst, now() + interval '2 minutes', now() + interval '2 hours')
    ON CONFLICT (instance_name) DO UPDATE
      SET next_slot_at = greatest(public.whatsapp_send_pace.next_slot_at, EXCLUDED.next_slot_at),
          warm_until = EXCLUDED.warm_until, updated_at = now();
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW; -- nunca impede a gravação da integração
END;
$$;
REVOKE EXECUTE ON FUNCTION public.whatsapp_pace_on_reconnect() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_whatsapp_pace_on_reconnect ON public.integrations;
CREATE TRIGGER trg_whatsapp_pace_on_reconnect
  AFTER UPDATE OF status ON public.integrations
  FOR EACH ROW EXECUTE FUNCTION public.whatsapp_pace_on_reconnect();
