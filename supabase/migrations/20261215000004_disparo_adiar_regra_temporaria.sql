-- Auditoria das automações (15/12/2026), disparos 3: contato barrado por regra de contato TEMPORÁRIA (limite diário de
-- mensagens por pessoa, prioridade de quem recebeu mensagem automática há pouco) virava falha para sempre. Agora fica
-- pendente com retry_after e o bulk-campaign-processor tenta de novo depois (bulk-campaign-processor/deferred.ts).

ALTER TABLE public.campaign_contacts ADD COLUMN IF NOT EXISTS retry_after timestamptz;
COMMENT ON COLUMN public.campaign_contacts.retry_after IS
  'Contato adiado por regra de contato temporária: não é tentado antes desta hora (NULL = pode ser tentado).';
