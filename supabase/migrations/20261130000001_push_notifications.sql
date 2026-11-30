-- Notificações no celular (Web Push, 30/11/2026): aparelhos inscritos, fila de avisos e gatilhos de venda e atendimento.
--
-- Quem envia é a edge function `push-dispatch` (VAPID + aes128gcm, `_shared/web-push.ts`). Ela é chamada na hora por
-- pg_net quando entra aviso na fila e por um cron de segurança a cada minuto (só quando há fila pendente).
--
-- Avisos:
--   * venda   : pedido que ENTRA em status de venda (mesma regra do dashboard): LI por `li_status_is_sale`; Bling por
--               `bling_status_is_sale` e fora as cópias de pedido da LI. Só pedido de até 7 dias (importação do histórico
--               não vira aviso). Um aviso por pedido (dedupe_key).
--   * atendimento: conversa que vira "pendente" (cliente pediu atendente ou respondeu automação) e mensagem do cliente em
--               conversa pendente ou aberta em modo humano. No máximo 1 aviso por conversa a cada 2 minutos.
--   * teste   : botão "Enviar teste" da tela de Configurações → Notificações.
-- Aviso nunca quebra a sincronização nem o webhook: os gatilhos engolem erro (RAISE WARNING).

-- 1) Aparelhos -----------------------------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth text NOT NULL,
  user_agent text,
  notify_sales boolean NOT NULL DEFAULT true,
  notify_attendance boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  last_success_at timestamptz,
  last_error text,
  failure_count integer NOT NULL DEFAULT 0,
  CONSTRAINT uq_push_subscriptions_user_endpoint UNIQUE (user_id, endpoint),
  -- só serviços de push conhecidos (Apple, Google/Chrome, Mozilla, Microsoft): o despachante nunca faz POST para outro lugar
  CONSTRAINT ck_push_subscriptions_endpoint CHECK (
    endpoint ~ '^https://(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+(\.[a-z0-9-]+)*\.notify\.windows\.com)/'
    AND length(endpoint) <= 1024
  ),
  CONSTRAINT ck_push_subscriptions_keys CHECK (
    p256dh ~ '^[A-Za-z0-9_-]{80,100}={0,2}$' AND auth ~ '^[A-Za-z0-9_-]{16,44}={0,2}$'
  )
);

COMMENT ON TABLE public.push_subscriptions IS
  'Aparelhos que recebem notificação no celular/navegador (Web Push), por usuário. Escrita só pelas RPCs save/remove_push_subscription.';

-- 2) Fila de avisos ------------------------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.push_outbox (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('sale', 'attendance', 'test')),
  target_user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,  -- NULL = todos da loja com permissão
  title text NOT NULL,
  body text NOT NULL,
  url text NOT NULL DEFAULT '/',
  tag text,                    -- agrupa no aparelho e limita a 1 aviso por conversa a cada 2 min
  ref_table text,
  ref_id uuid,
  dedupe_key text,
  not_before timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  sent_at timestamptz,
  result jsonb
);

-- índice único COMPLETO (ON CONFLICT não infere índice parcial); NULL não conflita
CREATE UNIQUE INDEX IF NOT EXISTS uq_push_outbox_dedupe ON public.push_outbox (dedupe_key);
CREATE INDEX IF NOT EXISTS ix_push_outbox_pending ON public.push_outbox (not_before) WHERE sent_at IS NULL;
CREATE INDEX IF NOT EXISTS ix_push_outbox_tag_recent ON public.push_outbox (tag, created_at DESC) WHERE tag IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_push_outbox_created ON public.push_outbox (created_at);

COMMENT ON TABLE public.push_outbox IS
  'Fila de notificações Web Push (venda, atendimento, teste). Enviada pela edge function push-dispatch; apagada aos 30 dias.';

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_outbox ENABLE ROW LEVEL SECURITY;
-- sem acesso direto pela API: o app usa as RPCs abaixo e o despachante usa service_role
REVOKE ALL ON public.push_subscriptions, public.push_outbox FROM anon, authenticated;

-- 3) Textos ----------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.push_brl(_v numeric)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  -- '.' e ',' do to_char não dependem do idioma do servidor; depois troca para o formato brasileiro
  SELECT 'R$ ' || translate(to_char(coalesce(_v, 0), 'FM999,999,990.00'), ',.', '.,')
$$;

CREATE OR REPLACE FUNCTION public.push_short_name(_name text)
RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  -- "VICTOR HUGO FELIX SILVA" -> "Victor S." (tela de bloqueio mostra só o necessário)
  SELECT CASE
    WHEN n = '' THEN NULL
    WHEN position(' ' IN n) = 0 THEN initcap(n)
    ELSE initcap(split_part(n, ' ', 1)) || ' ' || upper(left(regexp_replace(n, '^.* ', ''), 1)) || '.'
  END
  FROM (SELECT regexp_replace(btrim(coalesce(_name, '')), '\s+', ' ', 'g') AS n) x
$$;

-- 4) Gatilhos de venda -----------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.push_enqueue_li_sale()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _total numeric;
  _store text;
BEGIN
  IF NEW.created_at_remote IS NULL OR NEW.created_at_remote < now() - interval '7 days' THEN
    RETURN NULL;
  END IF;
  _total := coalesce(nullif(NEW.totals_json->>'total', '')::numeric, nullif(NEW.raw_json->>'valor_total', '')::numeric);
  SELECT t.name INTO _store FROM public.tenants t WHERE t.id = NEW.tenant_id;
  INSERT INTO public.push_outbox (tenant_id, kind, title, body, url, tag, ref_table, ref_id, dedupe_key)
  VALUES (
    NEW.tenant_id, 'sale',
    '💰 Nova venda · ' || public.push_brl(_total),
    concat_ws(' · ', _store, 'Pedido #' || NEW.order_number, public.push_short_name(NEW.raw_json->'cliente'->>'nome'), 'Loja Integrada'),
    '/sales/' || NEW.integration_id, 'sale-' || NEW.id, 'li_orders', NEW.id, 'sale:li:' || NEW.id
  )
  ON CONFLICT (dedupe_key) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_enqueue_li_sale (pedido %): %', NEW.id, SQLERRM;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS trg_push_li_sale_insert ON public.li_orders;
CREATE TRIGGER trg_push_li_sale_insert
  AFTER INSERT ON public.li_orders
  FOR EACH ROW WHEN (public.li_status_is_sale(NEW.status_name))
  EXECUTE FUNCTION public.push_enqueue_li_sale();

-- pedido que entra "aguardando pagamento" (ou sem status, na gravação em 2 etapas) avisa quando o status vira venda
DROP TRIGGER IF EXISTS trg_push_li_sale_update ON public.li_orders;
CREATE TRIGGER trg_push_li_sale_update
  AFTER UPDATE OF status_name ON public.li_orders
  FOR EACH ROW WHEN (public.li_status_is_sale(NEW.status_name) AND NOT public.li_status_is_sale(OLD.status_name))
  EXECUTE FUNCTION public.push_enqueue_li_sale();

CREATE OR REPLACE FUNCTION public.push_enqueue_bling_sale()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _store text;
BEGIN
  IF NEW.data_criacao IS NULL OR NEW.data_criacao < now() - interval '7 days' THEN RETURN NULL; END IF;
  IF NOT public.bling_status_is_sale(NEW.integration_id, NEW.situacao_id) THEN RETURN NULL; END IF;
  IF public.bling_order_is_li_copy(NEW.tenant_id, NEW.numero_loja) THEN RETURN NULL; END IF;
  SELECT t.name INTO _store FROM public.tenants t WHERE t.id = NEW.tenant_id;
  INSERT INTO public.push_outbox (tenant_id, kind, title, body, url, tag, ref_table, ref_id, dedupe_key, not_before)
  VALUES (
    NEW.tenant_id, 'sale',
    '💰 Nova venda · ' || public.push_brl(NEW.valor_total),
    concat_ws(' · ', _store, 'Pedido #' || NEW.numero, public.push_short_name(NEW.cliente_nome), coalesce(nullif(btrim(NEW.loja_nome), ''), 'Bling')),
    '/sales/' || NEW.integration_id, 'sale-' || NEW.id, 'bling_orders', NEW.id, 'sale:bling:' || NEW.id,
    -- pedido com número de loja pode ser cópia de um pedido da LI que ainda não sincronizou: espera e confere de novo
    CASE WHEN coalesce(NEW.numero_loja, '') <> '' THEN now() + interval '10 minutes' ELSE now() END
  )
  ON CONFLICT (dedupe_key) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_enqueue_bling_sale (pedido %): %', NEW.id, SQLERRM;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS trg_push_bling_sale ON public.bling_orders;
CREATE TRIGGER trg_push_bling_sale
  AFTER INSERT ON public.bling_orders
  FOR EACH ROW EXECUTE FUNCTION public.push_enqueue_bling_sale();

-- 5) Gatilhos de atendimento -------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.push_enqueue_handoff()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _store text;
  _who text;
BEGIN
  -- já estava pendente com o mesmo responsável: não é novidade
  IF TG_OP = 'UPDATE' AND OLD.status = 'pending' AND OLD.assigned_to IS NOT DISTINCT FROM NEW.assigned_to THEN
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

DROP TRIGGER IF EXISTS trg_push_handoff ON public.conversations;
CREATE TRIGGER trg_push_handoff
  AFTER INSERT OR UPDATE OF status, assigned_to ON public.conversations
  FOR EACH ROW WHEN (NEW.status = 'pending' AND NEW.closed_at IS NULL)
  EXECUTE FUNCTION public.push_enqueue_handoff();

CREATE OR REPLACE FUNCTION public.push_enqueue_inbound_message()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _c record;
  _store text;
  _preview text;
BEGIN
  SELECT cv.id, cv.tenant_id, cv.status, cv.handoff_mode, cv.assigned_to, cv.closed_at, ct.name AS contact_name
    INTO _c
  FROM public.conversations cv
  LEFT JOIN public.contacts ct ON ct.id = cv.contact_id
  WHERE cv.id = NEW.conversation_id;
  IF NOT FOUND OR _c.closed_at IS NOT NULL THEN RETURN NULL; END IF;
  -- robô/IA respondendo: não avisa (só quando a conversa está com gente)
  IF NOT (_c.status = 'pending' OR (_c.status = 'open' AND coalesce(_c.handoff_mode, false))) THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.push_outbox o
             WHERE o.tag = 'conv-' || _c.id AND o.created_at > now() - interval '2 minutes') THEN
    RETURN NULL;
  END IF;
  SELECT t.name INTO _store FROM public.tenants t WHERE t.id = _c.tenant_id;
  _preview := nullif(btrim(regexp_replace(coalesce(NEW.content, ''), '\s+', ' ', 'g')), '');
  INSERT INTO public.push_outbox (tenant_id, kind, target_user_id, title, body, url, tag, ref_table, ref_id)
  VALUES (
    _c.tenant_id, 'attendance', _c.assigned_to,
    '💬 Mensagem de ' || coalesce(public.push_short_name(_c.contact_name), 'Cliente'),
    concat_ws(' · ', _store, coalesce(left(_preview, 120), 'Nova mensagem')),
    '/atendimentos?c=' || _c.id, 'conv-' || _c.id, 'conversations', _c.id
  );
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_enqueue_inbound_message (mensagem %): %', NEW.id, SQLERRM;
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS trg_push_inbound_message ON public.messages;
CREATE TRIGGER trg_push_inbound_message
  AFTER INSERT ON public.messages
  FOR EACH ROW WHEN (NEW.direction = 'inbound' AND NEW.sender_type = 'contact')
  EXECUTE FUNCTION public.push_enqueue_inbound_message();

-- 6) Envio imediato: aviso novo na fila chama o despachante (pg_net, depois do COMMIT) -----------------------------------

CREATE OR REPLACE FUNCTION public.push_outbox_kick()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM new_rows WHERE not_before <= now()) THEN
    PERFORM net.http_post(
      url := public.functions_base_url() || '/functions/v1/push-dispatch',
      headers := public.get_internal_headers(),
      body := '{}'::jsonb,
      timeout_milliseconds := 30000
    );
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_outbox_kick: %', SQLERRM;  -- o cron de 1 minuto envia
  RETURN NULL;
END
$$;

DROP TRIGGER IF EXISTS trg_push_outbox_kick ON public.push_outbox;
CREATE TRIGGER trg_push_outbox_kick
  AFTER INSERT ON public.push_outbox
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.push_outbox_kick();

-- 7) Despachante (só service_role) ---------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.claim_push_outbox(_limit integer DEFAULT 50)
RETURNS SETOF public.push_outbox
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  DELETE FROM public.push_outbox WHERE created_at < now() - interval '30 days';

  -- venda do Bling que virou cópia de pedido da LI: quem avisa é a LI
  UPDATE public.push_outbox o
     SET sent_at = now(), result = jsonb_build_object('skipped', 'li_copy')
    FROM public.bling_orders b
   WHERE o.sent_at IS NULL AND o.ref_table = 'bling_orders' AND b.id = o.ref_id
     AND o.not_before <= now()
     AND public.bling_order_is_li_copy(b.tenant_id, b.numero_loja);

  -- fila parada (servidor fora do ar): aviso velho não sai mais
  UPDATE public.push_outbox
     SET sent_at = now(), result = jsonb_build_object('skipped', 'expired')
   WHERE sent_at IS NULL
     AND created_at < now() - CASE WHEN kind = 'sale' THEN interval '6 hours' ELSE interval '1 hour' END;

  RETURN QUERY
  UPDATE public.push_outbox o
     SET claimed_at = now(), attempts = o.attempts + 1
   WHERE o.id IN (
     SELECT q.id FROM public.push_outbox q
      WHERE q.sent_at IS NULL AND q.not_before <= now() AND q.attempts < 5
        AND (q.claimed_at IS NULL OR q.claimed_at < now() - interval '2 minutes')
      ORDER BY q.id
      LIMIT greatest(1, least(coalesce(_limit, 50), 200))
      FOR UPDATE SKIP LOCKED
   )
  RETURNING o.*;
END
$$;

CREATE OR REPLACE FUNCTION public.get_push_targets(_outbox_id bigint)
RETURNS TABLE (subscription_id uuid, user_id uuid, endpoint text, p256dh text, auth text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  WITH o AS (
    SELECT * FROM public.push_outbox WHERE id = _outbox_id
  ),
  members AS (
    SELECT t.owner_id AS user_id, true AS is_admin
      FROM public.tenants t JOIN o ON o.tenant_id = t.id
     WHERE t.owner_id IS NOT NULL
    UNION ALL
    SELECT tm.user_id, tm.role IN ('owner', 'admin')
      FROM public.team_members tm JOIN o ON o.tenant_id = tm.tenant_id
  ),
  allowed AS (
    SELECT DISTINCT m.user_id
      FROM members m CROSS JOIN o
     WHERE (o.target_user_id IS NULL OR m.user_id = o.target_user_id)
       AND (
         o.kind = 'test' OR m.is_admin OR EXISTS (
           SELECT 1
             FROM public.member_permissions mp
             JOIN public.team_members tm ON tm.id = mp.team_member_id
            WHERE tm.tenant_id = o.tenant_id AND tm.user_id = m.user_id AND mp.can_view
              AND mp.permission::text = ANY (CASE WHEN o.kind = 'sale' THEN ARRAY['sales', 'dashboard']
                                                  ELSE ARRAY['conversations'] END)
         )
       )
  )
  SELECT s.id, s.user_id, s.endpoint, s.p256dh, s.auth
    FROM public.push_subscriptions s
    JOIN allowed a ON a.user_id = s.user_id
   CROSS JOIN o
   WHERE CASE o.kind WHEN 'sale' THEN s.notify_sales WHEN 'attendance' THEN s.notify_attendance ELSE true END
$$;

CREATE OR REPLACE FUNCTION public.finish_push_outbox(
  _id bigint,
  _result jsonb,
  _retry boolean DEFAULT false,
  _ok uuid[] DEFAULT '{}',
  _gone uuid[] DEFAULT '{}',
  _failed jsonb DEFAULT '[]'
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- aparelho que o serviço de push diz que não existe mais (404/410) sai na hora
  DELETE FROM public.push_subscriptions WHERE id = ANY (coalesce(_gone, '{}'));
  UPDATE public.push_subscriptions
     SET last_success_at = now(), failure_count = 0, last_error = NULL
   WHERE id = ANY (coalesce(_ok, '{}'));
  UPDATE public.push_subscriptions s
     SET failure_count = s.failure_count + 1, last_error = left(f.err, 300)
    FROM jsonb_to_recordset(coalesce(_failed, '[]'::jsonb)) AS f(id uuid, err text)
   WHERE s.id = f.id;
  -- falha permanente (ex.: chave trocada): sai depois de 20 falhas seguidas
  DELETE FROM public.push_subscriptions WHERE failure_count >= 20;

  UPDATE public.push_outbox
     SET sent_at = CASE WHEN _retry THEN NULL ELSE now() END,
         claimed_at = CASE WHEN _retry THEN NULL ELSE claimed_at END,
         not_before = CASE WHEN _retry THEN now() + interval '1 minute' ELSE not_before END,
         result = _result
   WHERE id = _id;
END
$$;

-- 8) App (usuário logado) ------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.save_push_subscription(
  _endpoint text,
  _p256dh text,
  _auth text,
  _user_agent text DEFAULT NULL,
  _notify_sales boolean DEFAULT NULL,
  _notify_attendance boolean DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _row public.push_subscriptions;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'Faça login para ativar as notificações' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.push_subscriptions AS s (user_id, endpoint, p256dh, auth, user_agent, notify_sales, notify_attendance)
  VALUES (_uid, _endpoint, _p256dh, _auth, left(_user_agent, 300), coalesce(_notify_sales, true), coalesce(_notify_attendance, true))
  ON CONFLICT (user_id, endpoint) DO UPDATE SET
    p256dh = EXCLUDED.p256dh,
    auth = EXCLUDED.auth,
    user_agent = coalesce(EXCLUDED.user_agent, s.user_agent),
    notify_sales = coalesce(_notify_sales, s.notify_sales),
    notify_attendance = coalesce(_notify_attendance, s.notify_attendance),
    last_seen_at = now()
  RETURNING * INTO _row;
  RETURN jsonb_build_object(
    'notify_sales', _row.notify_sales,
    'notify_attendance', _row.notify_attendance,
    'devices', (SELECT count(*) FROM public.push_subscriptions WHERE user_id = _uid)
  );
END
$$;

CREATE OR REPLACE FUNCTION public.remove_push_subscription(_endpoint text)
RETURNS integer
LANGUAGE sql SECURITY DEFINER
SET search_path = public
AS $$
  WITH d AS (
    DELETE FROM public.push_subscriptions WHERE user_id = auth.uid() AND endpoint = _endpoint RETURNING 1
  )
  SELECT count(*)::integer FROM d
$$;

CREATE OR REPLACE FUNCTION public.get_push_status(_endpoint text DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'devices', (SELECT count(*) FROM public.push_subscriptions WHERE user_id = auth.uid()),
    'this_device', (
      SELECT jsonb_build_object(
        'notify_sales', s.notify_sales,
        'notify_attendance', s.notify_attendance,
        'last_success_at', s.last_success_at,
        'last_error', s.last_error
      )
      FROM public.push_subscriptions s
      WHERE s.user_id = auth.uid() AND s.endpoint = _endpoint
    )
  )
$$;

CREATE OR REPLACE FUNCTION public.send_push_test()
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _tenant uuid;
  _store text;
  _id bigint;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'Faça login para enviar o teste' USING ERRCODE = '42501';
  END IF;
  _tenant := public.get_user_tenant_id(_uid);
  IF _tenant IS NULL THEN
    RAISE EXCEPTION 'Conta sem loja' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.push_outbox
             WHERE kind = 'test' AND target_user_id = _uid AND created_at > now() - interval '10 seconds') THEN
    RAISE EXCEPTION 'Aguarde alguns segundos para enviar outro teste';
  END IF;
  SELECT t.name INTO _store FROM public.tenants t WHERE t.id = _tenant;
  INSERT INTO public.push_outbox (tenant_id, kind, target_user_id, title, body, url, tag)
  VALUES (_tenant, 'test', _uid, '🔔 Teste do SpyPro',
          coalesce(_store, 'Sua loja') || ' · as notificações deste aparelho estão funcionando.', '/settings', 'push-test')
  RETURNING id INTO _id;
  RETURN _id;
END
$$;

CREATE OR REPLACE FUNCTION public.get_push_test_result(_id bigint)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object('sent', o.sent_at IS NOT NULL, 'result', o.result)
    FROM public.push_outbox o
   WHERE o.id = _id AND o.kind = 'test' AND o.target_user_id = auth.uid()
$$;

-- 9) Permissões ----------------------------------------------------------------------------------------------------

REVOKE ALL ON FUNCTION public.push_brl(numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.push_short_name(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.push_enqueue_li_sale() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.push_enqueue_bling_sale() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.push_enqueue_handoff() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.push_enqueue_inbound_message() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.push_outbox_kick() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_push_outbox(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_push_targets(bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_push_outbox(bigint, jsonb, boolean, uuid[], uuid[], jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_push_outbox(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_push_targets(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.finish_push_outbox(bigint, jsonb, boolean, uuid[], uuid[], jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.save_push_subscription(text, text, text, text, boolean, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_push_subscription(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_push_status(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.send_push_test() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_push_test_result(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_push_subscription(text, text, text, text, boolean, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_push_subscription(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_push_status(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.send_push_test() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_push_test_result(bigint) TO authenticated;

-- 10) Cron de segurança: só chama quando há aviso pendente -------------------------------------------------------

SELECT cron.unschedule('push-dispatch') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'push-dispatch');
SELECT cron.schedule('push-dispatch', '* * * * *', $cron$
  SELECT net.http_post(
    url := public.functions_base_url() || '/functions/v1/push-dispatch',
    headers := public.get_internal_headers(),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  ) WHERE EXISTS (SELECT 1 FROM public.push_outbox
                   WHERE sent_at IS NULL AND not_before <= now() AND created_at > now() - interval '6 hours')
$cron$);
