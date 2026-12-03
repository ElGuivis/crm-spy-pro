-- Avisos no celular: atendimento só por ação do CLIENTE (02/12/2026).
--
-- Problema: ao responder pelo CRM, o `send-message` atribui a conversa a quem respondeu (`assigned_to`) e ela continua
-- "pendente". O gatilho `trg_push_handoff` também olhava a troca de responsável e mandava "<cliente> pediu atendente"
-- PARA QUEM TINHA ACABADO DE RESPONDER (avisos 9, 15, 16 e 40, de 30/11 a 02/12, nasceram no mesmo segundo da 1ª
-- resposta do atendente). Pior: o aviso falso usava a etiqueta da conversa (`conv-<id>`) e segurava por 2 minutos os
-- avisos verdadeiros das mensagens do cliente.
--
-- Agora o aviso de atendimento sai só quando:
--   * a conversa ENTRA em "pendente" — o cliente pediu atendente no menu, respondeu uma automação ou a IA transferiu
--     (todas as passagens para "pendente" no código vêm do cliente; o painel nunca grava "pendente");
--   * chega mensagem do cliente numa conversa com gente (`trg_push_inbound_message`, sem mudança).
-- Troca de responsável (resposta do atendente, "assumir", transferência) não avisa mais ninguém.
-- Mensagem enviada pelo próprio WhatsApp do celular (fromMe) nem é gravada (`whatsapp-webhook`), então não avisa.

CREATE OR REPLACE FUNCTION public.push_enqueue_handoff()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _store text;
  _who text;
BEGIN
  -- já estava pendente: não é novidade (inclusive quando só muda o responsável, como na 1ª resposta do atendente)
  IF TG_OP = 'UPDATE' AND OLD.status = 'pending' THEN
    RETURN NULL;
  END IF;
  IF EXISTS (SELECT 1 FROM public.push_outbox o
             WHERE o.tag = 'conv-' || NEW.id AND o.created_at > now() - interval '2 minutes') THEN
    RETURN NULL;
  END IF;
  SELECT t.name INTO _store FROM public.tenants t WHERE t.id = NEW.tenant_id;
  SELECT public.push_short_name(c.name) INTO _who FROM public.contacts c WHERE c.id = NEW.contact_id;
  INSERT INTO public.push_outbox (tenant_id, kind, target_user_id, title, body, url, tag, ref_table, ref_id)
  VALUES (
    NEW.tenant_id, 'attendance', NEW.assigned_to,
    '💬 ' || coalesce(_who, 'Cliente') || ' pediu atendente',
    concat_ws(' · ', _store, 'Conversa aguardando atendimento'),
    '/atendimentos?c=' || NEW.id, 'conv-' || NEW.id, 'conversations', NEW.id
  );
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_enqueue_handoff (conversa %): %', NEW.id, SQLERRM;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION public.push_enqueue_handoff() FROM PUBLIC, anon, authenticated;

-- só a coluna status: mudar o responsável não dispara mais o gatilho
CREATE OR REPLACE TRIGGER trg_push_handoff
  AFTER INSERT OR UPDATE OF status ON public.conversations
  FOR EACH ROW WHEN (NEW.status = 'pending' AND NEW.closed_at IS NULL)
  EXECUTE FUNCTION public.push_enqueue_handoff();
