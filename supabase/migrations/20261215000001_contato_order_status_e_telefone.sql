-- Auditoria das automações (15/12/2026): regras de contato.
-- M1: o aviso de status do pedido grava o toque com purpose 'order_status' (message-queue-processor), mas o CHECK
--     não aceitava esse valor: 222 avisos sumiam do registro (limite diário e "disparo cede a quem recebeu mensagem").
-- M2: get_contact_blockers comparava telefone exato; o mesmo celular com e sem o 9 escapava do limite diário.
--     Agora compara pela chave br_phone_key (a mesma usada para contact_blocks). Telefone e e-mail em listas separadas.

BEGIN;

ALTER TABLE public.customer_touches DROP CONSTRAINT customer_touches_purpose_check;
ALTER TABLE public.customer_touches ADD CONSTRAINT customer_touches_purpose_check CHECK (purpose = ANY (ARRAY[
  'campaign'::text, 'bulk'::text, 'recovery'::text, 'welcome'::text, 'cashback'::text, 'cashback_reminder'::text,
  'birthday'::text, 'reactivation'::text, 'order_status'::text]));

CREATE OR REPLACE FUNCTION public.get_contact_blockers(p_tenant_id uuid, p_emails text[], p_phones text[], p_purpose text)
 RETURNS TABLE(contact_key text, reason text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_enabled boolean := true; v_cap integer := 3; v_gap integer := 24;
  v_exempt boolean := p_purpose IN ('cashback', 'birthday', 'cashback_reminder', 'order_status');
  v_broadcast boolean := p_purpose IN ('campaign', 'bulk');
  v_emails text[] := COALESCE(p_emails, ARRAY[]::text[]);
  v_phones text[] := COALESCE(p_phones, ARRAY[]::text[]);
BEGIN
  IF NOT public.caller_has_tenant(p_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT cp.enabled, cp.daily_cap, cp.broadcast_gap_hours INTO v_enabled, v_cap, v_gap FROM public.contact_policies cp WHERE cp.tenant_id = p_tenant_id;
  v_enabled := COALESCE(v_enabled, true); v_cap := COALESCE(v_cap, 3); v_gap := COALESCE(v_gap, 24);

  RETURN QUERY
  SELECT e, 'suppressed'::text FROM unnest(v_emails) e
    WHERE EXISTS (SELECT 1 FROM public.email_suppression_list s WHERE s.tenant_id = p_tenant_id AND lower(s.email) = e AND s.reason IN ('unsubscribed', 'bounced', 'complained', 'invalid', 'blocked'))
  UNION ALL
  SELECT ph, 'blocked'::text FROM unnest(v_phones) ph
    WHERE EXISTS (SELECT 1 FROM public.contact_blocks b WHERE b.tenant_id = p_tenant_id AND public.br_phone_key(b.phone_e164) = public.br_phone_key(ph)
                    AND NOT (p_purpose = 'order_status' AND b.source = 'optout'))
  UNION ALL
  SELECT k, 'daily_cap'::text FROM unnest(v_emails) k
    WHERE v_enabled AND NOT v_exempt
      AND (SELECT count(*) FROM public.customer_touches t WHERE t.tenant_id = p_tenant_id AND t.sent_at >= now() - interval '24 hours' AND t.email = k) >= v_cap
  UNION ALL
  SELECT k, 'daily_cap'::text FROM unnest(v_phones) k
    WHERE v_enabled AND NOT v_exempt
      AND (SELECT count(*) FROM public.customer_touches t WHERE t.tenant_id = p_tenant_id AND t.sent_at >= now() - interval '24 hours'
             AND t.phone IS NOT NULL AND public.br_phone_key(t.phone) = public.br_phone_key(k)) >= v_cap
  UNION ALL
  SELECT k, 'priority_gap'::text FROM unnest(v_emails) k
    WHERE v_enabled AND v_broadcast AND v_gap > 0
      AND EXISTS (SELECT 1 FROM public.customer_touches t WHERE t.tenant_id = p_tenant_id AND t.sent_at >= now() - make_interval(hours => v_gap)
                    AND t.purpose NOT IN ('campaign', 'bulk') AND t.email = k)
  UNION ALL
  SELECT k, 'priority_gap'::text FROM unnest(v_phones) k
    WHERE v_enabled AND v_broadcast AND v_gap > 0
      AND EXISTS (SELECT 1 FROM public.customer_touches t WHERE t.tenant_id = p_tenant_id AND t.sent_at >= now() - make_interval(hours => v_gap)
                    AND t.purpose NOT IN ('campaign', 'bulk') AND t.phone IS NOT NULL AND public.br_phone_key(t.phone) = public.br_phone_key(k));
END;
$function$;

COMMIT;
