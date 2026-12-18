--
-- PostgreSQL database dump
--

\restrict kWuNlSaKlJsx87Eh7dBgxURd6ltchY1VWrAr2tnfNcb2B0c5njHqqzomuQiZZ7K

-- Dumped from database version 17.6
-- Dumped by pg_dump version 17.6

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: public; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA public;


--
-- Name: email_campaign_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.email_campaign_status AS ENUM (
    'draft',
    'scheduled',
    'sending',
    'sent',
    'paused',
    'canceled',
    'error'
);


--
-- Name: email_campaign_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.email_campaign_type AS ENUM (
    'newsletter',
    'promotion',
    'relationship',
    'automation',
    'update'
);


--
-- Name: email_template_type; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.email_template_type AS ENUM (
    'newsletter',
    'promotional',
    'reactivation',
    'launch',
    'relationship'
);


--
-- Name: instagram_channel_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.instagram_channel_status AS ENUM (
    'connected',
    'expiring',
    'expired',
    'error',
    'disconnected'
);


--
-- Name: instagram_delivery_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.instagram_delivery_status AS ENUM (
    'pending',
    'sent',
    'delivered',
    'read',
    'failed'
);


--
-- Name: instagram_message_direction; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.instagram_message_direction AS ENUM (
    'incoming',
    'outgoing',
    'inbound',
    'outbound'
);


--
-- Name: instagram_outbox_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.instagram_outbox_status AS ENUM (
    'queued',
    'processing',
    'sent',
    'failed',
    'dead_letter',
    'pending',
    'retry',
    'sending',
    'dead'
);


--
-- Name: instagram_thread_status; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.instagram_thread_status AS ENUM (
    'open',
    'pending',
    'bot_active',
    'human_active',
    'paused',
    'closed',
    'spam',
    'blocked'
);


--
-- Name: module_permission; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.module_permission AS ENUM (
    'dashboard',
    'sales',
    'clients',
    'conversations',
    'automations',
    'integrations',
    'settings',
    'coupons',
    'products',
    'contacts',
    'tenants'
);


--
-- Name: team_role; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.team_role AS ENUM (
    'owner',
    'admin',
    'member'
);


--
-- Name: add_message_to_buffer(uuid, uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.add_message_to_buffer(_conversation_id uuid, _message_id uuid, _delay_seconds integer DEFAULT 3) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  UPDATE public.conversations
     SET buffered_message_ids = array_append(coalesce(buffered_message_ids, ARRAY[]::uuid[]), _message_id),
         pending_ai_response_at = coalesce(pending_ai_response_at, now() + make_interval(secs => _delay_seconds)),
         updated_at = now()
   WHERE id = _conversation_id;
END;
$$;


--
-- Name: add_tokens(uuid, integer, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.add_tokens(_tenant_id uuid, _amount integer, _type text, _description text DEFAULT NULL::text, _reference_id text DEFAULT NULL::text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _current_balance integer;
  _new_balance integer;
BEGIN
  IF NOT public.caller_has_tenant(_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- Get current balance with lock, create if not exists
  SELECT balance INTO _current_balance
  FROM public.tenant_tokens
  WHERE tenant_id = _tenant_id
  FOR UPDATE;
  
  IF _current_balance IS NULL THEN
    -- Create new token record
    INSERT INTO public.tenant_tokens (tenant_id, balance)
    VALUES (_tenant_id, _amount);
    _new_balance := _amount;
  ELSE
    -- Update existing balance
    _new_balance := _current_balance + _amount;
    UPDATE public.tenant_tokens
    SET balance = _new_balance, updated_at = now()
    WHERE tenant_id = _tenant_id;
  END IF;
  
  -- Record transaction
  INSERT INTO public.token_transactions (tenant_id, amount, type, description, reference_id, balance_after)
  VALUES (_tenant_id, _amount, _type, _description, _reference_id, _new_balance);
  
  RETURN true;
END;
$$;


--
-- Name: archive_orphan_flow_campaigns(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.archive_orphan_flow_campaigns() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE n integer;
BEGIN
  UPDATE public.email_campaigns c SET is_archived = true
  WHERE c.flow_kind IS NOT NULL AND NOT c.is_archived AND COALESCE(c.total_sent, 0) = 0 AND c.created_at < now() - interval '1 day'
    AND NOT EXISTS (
      SELECT 1 FROM public.abandonment_flows f, jsonb_array_elements(f.steps) s
      WHERE f.tenant_id = c.tenant_id AND s->'email'->>'campaign_id' = c.id::text
    );
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;


--
-- Name: birthday_recent_buyers(uuid, timestamp with time zone, uuid[], bigint[], text[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.birthday_recent_buyers(p_tenant_id uuid, p_since timestamp with time zone, p_li_ids uuid[], p_bling_ids bigint[], p_emails text[]) RETURNS TABLE(kind text, ref text)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT DISTINCT 'li'::text, o.customer_id::text
    FROM public.li_orders o
   WHERE o.customer_id = ANY(p_li_ids)
     AND o.tenant_id = p_tenant_id
     AND o.created_at_remote >= p_since
     AND public.li_status_is_sale(o.status_name)
  UNION
  SELECT DISTINCT 'email'::text, lower(btrim(o.raw_json->'cliente'->>'email'))
    FROM public.li_orders o
   WHERE o.tenant_id = p_tenant_id
     AND lower(btrim(o.raw_json->'cliente'->>'email')) = ANY(p_emails)
     AND o.created_at_remote >= p_since
     AND public.li_status_is_sale(o.status_name)
  UNION
  SELECT DISTINCT 'bling'::text, b.cliente_id::text
    FROM public.bling_orders b
   WHERE b.tenant_id = p_tenant_id
     AND b.cliente_id = ANY(p_bling_ids)
     AND b.data_criacao >= p_since
     AND public.bling_status_is_sale(b.integration_id, b.situacao_id::bigint)
     AND NOT public.bling_order_is_li_copy(b.tenant_id, b.numero_loja)
  UNION
  SELECT DISTINCT 'email'::text, lower(btrim(b.cliente_email))
    FROM public.bling_orders b
   WHERE b.tenant_id = p_tenant_id
     AND lower(btrim(b.cliente_email)) = ANY(p_emails)
     AND b.data_criacao >= p_since
     AND public.bling_status_is_sale(b.integration_id, b.situacao_id::bigint)
     AND NOT public.bling_order_is_li_copy(b.tenant_id, b.numero_loja)
$$;


--
-- Name: bling_order_is_li_copy(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bling_order_is_li_copy(_tenant_id uuid, _numero_loja text) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT coalesce(_numero_loja, '') <> '' AND EXISTS (
    SELECT 1 FROM public.li_orders lo WHERE lo.tenant_id = _tenant_id AND lo.order_number = _numero_loja)
$$;


--
-- Name: bling_orders_set_situacao_nome(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bling_orders_set_situacao_nome() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.situacao_id IS NOT NULL THEN
    NEW.situacao_nome := coalesce(
      (SELECT s.nome FROM public.bling_situacoes s WHERE s.integration_id = NEW.integration_id AND s.situacao_id = NEW.situacao_id),
      public.bling_situacao_padrao(NEW.situacao_id),
      NEW.situacao_nome);
  END IF;
  RETURN NEW;
END $$;


--
-- Name: bling_situacao_padrao(bigint); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bling_situacao_padrao(_id bigint) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT CASE _id WHEN 6 THEN 'Em aberto' WHEN 9 THEN 'Atendido' WHEN 12 THEN 'Cancelado'
    WHEN 15 THEN 'Em andamento' WHEN 18 THEN 'Venda Agenciada' WHEN 21 THEN 'Em digitação'
    WHEN 24 THEN 'Verificado' END
$$;


--
-- Name: bling_situacoes_propagate(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bling_situacoes_propagate() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  UPDATE public.bling_orders o SET situacao_nome = NEW.nome
   WHERE o.integration_id = NEW.integration_id AND o.situacao_id = NEW.situacao_id
     AND o.situacao_nome IS DISTINCT FROM NEW.nome;
  RETURN NEW;
END $$;


--
-- Name: bling_status_is_sale(uuid, bigint); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bling_status_is_sale(_integration_id uuid, _situacao_id bigint) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT coalesce(_situacao_id, 0) <> 12 AND NOT EXISTS (
    SELECT 1 FROM public.bling_situacoes s
    WHERE s.integration_id = _integration_id AND s.situacao_id = _situacao_id AND s.id_herdado = 12)
$$;


--
-- Name: block_new_signups(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.block_new_signups() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF coalesce(current_setting('app.allow_signup', true), '') = 'on' THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Cadastro desativado' USING ERRCODE = 'P0001';
END;
$$;


--
-- Name: br_phone_key(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.br_phone_key(p text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public'
    AS $_$
  SELECT CASE WHEN d ~ '^55[0-9]{2}[6-9][0-9]{7}$' THEN substr(d, 1, 4) || '9' || substr(d, 5) ELSE d END
  FROM (SELECT regexp_replace(coalesce(p, ''), '\D', '', 'g') AS d) x
$_$;


--
-- Name: br_phone_loose_key(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.br_phone_loose_key(p text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT CASE WHEN pg_catalog.length(d) BETWEEN 10 AND 11 THEN pg_catalog.left(d, 2) || pg_catalog.right(d, 8) END
  FROM (
    SELECT CASE WHEN pg_catalog.length(x) >= 12 AND x LIKE '55%' THEN pg_catalog.substr(x, 3) ELSE x END AS d
    FROM (SELECT pg_catalog.regexp_replace(pg_catalog.regexp_replace(COALESCE(p, ''), '\D', '', 'g'), '^0+', '') AS x) a
  ) b
$$;


--
-- Name: br_phone_match_key(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.br_phone_match_key(_phone text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public'
    AS $$
  SELECT CASE WHEN length(d) BETWEEN 10 AND 11 THEN left(d, 2) || right(d, 8) END
  FROM (
    SELECT CASE WHEN length(x) >= 12 AND x LIKE '55%' THEN substr(x, 3) ELSE x END AS d
    FROM (SELECT regexp_replace(regexp_replace(coalesce(_phone, ''), '\D', '', 'g'), '^0+', '') AS x) a
  ) b
$$;


--
-- Name: bulk_contact_phone_key(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bulk_contact_phone_key(p text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public'
    AS $$
  SELECT public.br_phone_key(CASE WHEN d !~ '^55' AND length(d) <= 11 THEN '55' || d ELSE d END)
  FROM (SELECT regexp_replace(regexp_replace(coalesce(p, ''), '\D', '', 'g'), '^0+', '') AS d) x
$$;


--
-- Name: bump_flow_campaign(uuid, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.bump_flow_campaign(p_campaign_id uuid, p_ok boolean) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  UPDATE public.email_campaigns
  SET total_sent = COALESCE(total_sent, 0) + CASE WHEN p_ok THEN 1 ELSE 0 END,
      total_delivered = COALESCE(total_delivered, 0) + CASE WHEN p_ok THEN 1 ELSE 0 END,
      total_recipients = COALESCE(total_recipients, 0) + 1,
      status = 'sent',
      sent_at = COALESCE(sent_at, now()),
      completed_at = now()
  WHERE id = p_campaign_id AND flow_kind IS NOT NULL;
$$;


--
-- Name: caller_has_tenant(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.caller_has_tenant(_tenant_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT public.caller_is_trusted() OR (
    auth.uid() IS NOT NULL AND (
      EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = _tenant_id AND t.owner_id = auth.uid())
      OR EXISTS (SELECT 1 FROM public.team_members tm WHERE tm.tenant_id = _tenant_id AND tm.user_id = auth.uid())
    )
  );
$$;


--
-- Name: caller_is_trusted(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.caller_is_trusted() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  -- service_role (edge functions) ou conexao direta ao banco (cron, admin). session_user nao muda dentro de
  -- funcoes SECURITY DEFINER; pelo PostgREST ele e sempre `authenticator`.
  SELECT coalesce(auth.role(), '') = 'service_role' OR session_user IN ('postgres', 'supabase_admin');
$$;


--
-- Name: caller_is_user(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.caller_is_user(_user_id uuid) RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT public.caller_is_trusted() OR (auth.uid() IS NOT NULL AND auth.uid() = _user_id);
$$;


--
-- Name: cashback_exclusions_set_key(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cashback_exclusions_set_key() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  NEW.customer_key := public.customer_key(NEW.email, NEW.phone);
  IF NEW.customer_key IS NULL THEN
    RAISE EXCEPTION 'Informe um e-mail ou telefone valido';
  END IF;
  RETURN NEW;
END $$;


--
-- Name: check_rate_limit(text, integer, integer, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.check_rate_limit(p_bucket text, p_max integer, p_window_seconds integer, p_increment boolean DEFAULT true) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_window timestamptz := to_timestamp(floor(extract(epoch FROM now()) / GREATEST(p_window_seconds, 1)) * GREATEST(p_window_seconds, 1));
  v_hits integer;
BEGIN
  IF p_increment THEN
    INSERT INTO public.public_rate_limits (bucket, window_start, hits) VALUES (left(p_bucket, 200), v_window, 1)
    ON CONFLICT (bucket, window_start) DO UPDATE SET hits = public.public_rate_limits.hits + 1
    RETURNING hits INTO v_hits;
    RETURN v_hits <= p_max;
  END IF;
  SELECT hits INTO v_hits FROM public.public_rate_limits WHERE bucket = left(p_bucket, 200) AND window_start = v_window;
  RETURN COALESCE(v_hits, 0) < p_max;
END;
$$;


--
-- Name: churn_at_risk_count(numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.churn_at_risk_count(p_threshold numeric) RETURNS bigint
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog'
    AS $$
  SELECT count(*) FROM public.churn_at_risk_customers((SELECT public.get_user_tenant_id(auth.uid())), p_threshold);
$$;


--
-- Name: churn_at_risk_customers(uuid, numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.churn_at_risk_customers(p_tenant_id uuid, p_threshold numeric) RETURNS TABLE(customer_id text, customer_name text, customer_email text, customer_phone text, churn_probability numeric, revenue_total numeric)
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'pg_catalog'
    AS $$
  -- 1 linha por pessoa (snapshot mais recente) e depois 1 por telefone: pessoas com e-mails diferentes
  -- mas o mesmo telefone receberiam a mensagem duas vezes
  SELECT DISTINCT ON (regexp_replace(s.customer_phone, '\D', '', 'g'))
         s.customer_id, s.customer_name, s.customer_email, s.customer_phone, s.churn_probability, s.revenue_total
  FROM (
    SELECT DISTINCT ON (customer_key(customer_email, customer_phone))
           customer_id, customer_name, customer_email, customer_phone, churn_probability, revenue_total
    FROM public.customer_rfm_snapshots
    WHERE tenant_id = p_tenant_id
      AND customer_key(customer_email, customer_phone) IS NOT NULL
    ORDER BY customer_key(customer_email, customer_phone), reference_date DESC, created_at DESC
  ) s
  WHERE s.churn_probability >= p_threshold
    AND s.customer_phone IS NOT NULL
    AND length(regexp_replace(s.customer_phone, '\D', '', 'g')) >= 10
  ORDER BY regexp_replace(s.customer_phone, '\D', '', 'g'), s.churn_probability DESC, s.revenue_total DESC NULLS LAST;
$$;


--
-- Name: claim_ai_buffer(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_ai_buffer(p_conversation uuid DEFAULT NULL::uuid) RETURNS TABLE(conversation_id uuid, message_ids uuid[])
    LANGUAGE sql
    SET search_path TO 'public'
    AS $$
  WITH c AS (
    SELECT cv.id, cv.buffered_message_ids AS ids
      FROM public.conversations cv
     WHERE cv.pending_ai_response_at IS NOT NULL AND cv.pending_ai_response_at <= now()
       AND cardinality(coalesce(cv.buffered_message_ids, ARRAY[]::uuid[])) > 0
       AND cv.status = 'bot' AND cv.ai_enabled
       AND (p_conversation IS NULL OR cv.id = p_conversation)
     FOR UPDATE SKIP LOCKED
  ), u AS (
    UPDATE public.conversations x
       SET pending_ai_response_at = NULL, buffered_message_ids = ARRAY[]::uuid[]
      FROM c WHERE x.id = c.id
    RETURNING x.id
  )
  SELECT c.id, c.ids FROM c JOIN u ON u.id = c.id;
$$;


--
-- Name: claim_bulk_reply(uuid, text, text, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_bulk_reply(_tenant_id uuid, _phone_key text, _status text, _integration_id uuid DEFAULT NULL::uuid) RETURNS TABLE(contact_id uuid, campaign_id uuid, name text, variables jsonb, reply_message text, delay_min integer, delay_max integer)
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE r record;
BEGIN
  IF _status NOT IN ('sending', 'declined') THEN RAISE EXCEPTION 'status inválido'; END IF;
  SELECT cc.id, cc.campaign_id, cc.name, cc.variables, bc.reply_message AS msg,
         bc.reply_delay_min_seconds AS dmin, bc.reply_delay_max_seconds AS dmax,
         (cc.reply_status IS NULL) AS fresh
    INTO r
    FROM campaign_contacts cc
    JOIN bulk_campaigns bc ON bc.id = cc.campaign_id
   WHERE cc.tenant_id = _tenant_id
     AND public.bulk_contact_phone_key(cc.phone) = _phone_key
     AND cc.status = 'sent'
     AND (cc.reply_status IS NULL OR (cc.reply_status = 'sending' AND cc.replied_at < now() - interval '10 minutes'))
     AND cc.sent_at > now() - interval '24 hours'
     AND (_integration_id IS NULL OR cc.sent_integration_id = _integration_id)
     AND nullif(btrim(bc.reply_message), '') IS NOT NULL
   ORDER BY cc.sent_at DESC
   LIMIT 1
   FOR UPDATE OF cc SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;

  UPDATE campaign_contacts SET reply_status = _status, replied_at = now() WHERE id = r.id;
  IF r.fresh THEN UPDATE bulk_campaigns SET replied_count = replied_count + 1 WHERE id = r.campaign_id; END IF;
  RETURN QUERY SELECT r.id, r.campaign_id, r.name, r.variables, r.msg, r.dmin, r.dmax;
END $$;


--
-- Name: claim_catalog_send_slot(text, integer, integer, integer, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_catalog_send_slot(p_instance text, p_gap_ms integer DEFAULT 4000, p_warm_gap_ms integer DEFAULT 10000, p_hold_s integer DEFAULT 30, p_hold_warm_s integer DEFAULT 90, p_max_wait_ms integer DEFAULT 60000) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: domain_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.domain_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    event_type text NOT NULL,
    ref_id uuid NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    processed_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    locked_until timestamp with time zone,
    last_error text
);


--
-- Name: claim_domain_events(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_domain_events(p_limit integer DEFAULT 50) RETURNS SETOF public.domain_events
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  RETURN QUERY
  WITH picked AS (
    SELECT e.id FROM public.domain_events e
    WHERE e.processed_at IS NULL AND (e.locked_until IS NULL OR e.locked_until < now())
    ORDER BY e.created_at LIMIT p_limit FOR UPDATE SKIP LOCKED
  )
  UPDATE public.domain_events d SET locked_until = now() + interval '2 minutes', attempts = d.attempts + 1
  FROM picked WHERE d.id = picked.id
  RETURNING d.*;
END;
$$;


--
-- Name: email_send_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_send_queue (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    campaign_id uuid NOT NULL,
    recipient_email text NOT NULL,
    recipient_name text,
    recipient_phone text,
    sender_email text,
    sender_name text,
    status text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    error_message text,
    claimed_at timestamp with time zone,
    processed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT email_send_queue_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sending'::text, 'sent'::text, 'failed'::text])))
);


--
-- Name: claim_email_send_batch(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_email_send_batch(p_campaign_id uuid, p_limit integer DEFAULT 40) RETURNS SETOF public.email_send_queue
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT public.caller_is_trusted() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  UPDATE public.email_send_queue q
     SET status = 'sending', claimed_at = now(), attempts = q.attempts + 1
   WHERE q.id IN (
     SELECT id FROM public.email_send_queue
      WHERE campaign_id = p_campaign_id AND status = 'pending'
      ORDER BY id
      LIMIT GREATEST(p_limit, 1)
      FOR UPDATE SKIP LOCKED)
  RETURNING q.*;
END;
$$;


--
-- Name: claim_instagram_deliveries(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_instagram_deliveries(p_limit integer DEFAULT 20) RETURNS TABLE(id uuid)
    LANGUAGE sql
    SET search_path TO 'public'
    AS $$
  UPDATE public.instagram_webhook_deliveries d
     SET parse_status = 'processing', locked_at = now()
   WHERE d.id IN (
     SELECT x.id FROM public.instagram_webhook_deliveries x
      WHERE x.processed = false AND x.signature_valid
        AND (x.parse_status = 'pending' OR (x.parse_status = 'processing' AND x.locked_at < now() - interval '10 minutes'))
      ORDER BY x.created_at
      LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
      FOR UPDATE SKIP LOCKED)
  RETURNING d.id;
$$;


--
-- Name: claim_instagram_outbox(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_instagram_outbox(p_limit integer DEFAULT 20) RETURNS TABLE(id uuid)
    LANGUAGE sql
    SET search_path TO 'public'
    AS $$
  UPDATE public.instagram_outbox q
     SET status = 'sending', locked_at = now()
   WHERE q.id IN (
     SELECT o.id FROM public.instagram_outbox o
      WHERE ((o.status IN ('pending', 'retry', 'queued')) AND o.send_after <= now() AND o.attempt_count < 5)
         OR (o.status = 'sending' AND o.locked_at < now() - interval '10 minutes')
      ORDER BY o.created_at
      LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
      FOR UPDATE SKIP LOCKED)
  RETURNING q.id;
$$;


--
-- Name: claim_message_queue(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_message_queue(p_limit integer DEFAULT 50) RETURNS TABLE(id uuid)
    LANGUAGE sql
    SET search_path TO 'public'
    AS $$
  UPDATE public.message_queue q
     SET status = 'processing'
   WHERE q.id IN (
     SELECT m.id FROM public.message_queue m
      WHERE (m.status = 'pending' AND m.next_retry_at <= now())
         OR (m.status = 'processing' AND m.updated_at < now() - interval '10 minutes')
      ORDER BY m.next_retry_at
      LIMIT greatest(1, least(coalesce(p_limit, 50), 200))
      FOR UPDATE SKIP LOCKED)
  RETURNING q.id;
$$;


--
-- Name: claim_outbound_queue(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_outbound_queue(p_limit integer DEFAULT 20) RETURNS TABLE(id uuid)
    LANGUAGE sql
    SET search_path TO 'public'
    AS $$
  UPDATE public.outbound_queue q
     SET status = 'processing', locked_at = now()
   WHERE q.id IN (
     SELECT o.id FROM public.outbound_queue o
      WHERE (o.status IN ('pending', 'failed') AND o.next_retry_at <= now())
         OR (o.status = 'processing' AND o.locked_at < now() - interval '10 minutes')
      ORDER BY o.created_at
      LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
      FOR UPDATE SKIP LOCKED)
  RETURNING q.id;
$$;


--
-- Name: push_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.push_outbox (
    id bigint NOT NULL,
    tenant_id uuid NOT NULL,
    kind text NOT NULL,
    target_user_id uuid,
    title text NOT NULL,
    body text NOT NULL,
    url text DEFAULT '/'::text NOT NULL,
    tag text,
    ref_table text,
    ref_id uuid,
    dedupe_key text,
    not_before timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    claimed_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    sent_at timestamp with time zone,
    result jsonb,
    CONSTRAINT push_outbox_kind_check CHECK ((kind = ANY (ARRAY['sale'::text, 'attendance'::text, 'test'::text])))
);


--
-- Name: claim_push_outbox(integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_push_outbox(_limit integer DEFAULT 50) RETURNS SETOF public.push_outbox
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: claim_scheduled_bulk_replies(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_scheduled_bulk_replies(_campaign_id uuid, _limit integer) RETURNS TABLE(contact_id uuid, tenant_id uuid, name text, variables jsonb, reply_message text, reply_integration_id uuid, reply_phone text, reply_conversation_id uuid)
    LANGUAGE sql
    SET search_path TO 'public'
    AS $$
  WITH picked AS (
    SELECT cc.id
      FROM campaign_contacts cc
     WHERE cc.campaign_id = _campaign_id
       AND (cc.reply_status = 'scheduled'
            OR (cc.reply_status = 'sending' AND cc.reply_integration_id IS NOT NULL
                AND coalesce(cc.reply_claimed_at, cc.replied_at) < now() - interval '10 minutes'))
     ORDER BY cc.replied_at
     LIMIT greatest(1, least(_limit, 20))
     FOR UPDATE SKIP LOCKED
  )
  UPDATE campaign_contacts cc
     SET reply_status = 'sending', reply_claimed_at = now()
    FROM picked, bulk_campaigns bc
   WHERE cc.id = picked.id AND bc.id = cc.campaign_id
  RETURNING cc.id, cc.tenant_id, cc.name, cc.variables, bc.reply_message,
            cc.reply_integration_id, cc.reply_phone, cc.reply_conversation_id
$$;


--
-- Name: claim_whatsapp_send_slot(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.claim_whatsapp_send_slot(p_instance text, p_kind text DEFAULT 'promo'::text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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
$$;


--
-- Name: cleanup_customer_touches(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_customer_touches() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE n integer;
BEGIN
  DELETE FROM public.customer_touches WHERE sent_at < now() - interval '90 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;


--
-- Name: cleanup_domain_events(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_domain_events() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE n integer;
BEGIN
  DELETE FROM public.domain_events WHERE processed_at IS NOT NULL AND processed_at < now() - interval '30 days';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;


--
-- Name: cleanup_old_logs(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_old_logs() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE cutoff timestamptz := NOW() - INTERVAL '90 days';
BEGIN
  DELETE FROM public.ai_usage_logs WHERE created_at < cutoff;
  DELETE FROM public.email_events WHERE created_at < cutoff;
  DELETE FROM public.email_campaign_logs WHERE created_at < cutoff;
  DELETE FROM public.function_metrics WHERE created_at < cutoff;
  DELETE FROM public.instagram_event_log WHERE created_at < cutoff;
  DELETE FROM public.instagram_comment_replies_log WHERE created_at < cutoff;
  DELETE FROM public.instagram_data_collection_events WHERE created_at < cutoff;
END;
$$;


--
-- Name: cleanup_operational_logs(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_operational_logs() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'cron', 'net'
    AS $$
DECLARE
  cutoff timestamptz := NOW() - INTERVAL '7 days';
BEGIN
  DELETE FROM cron.job_run_details WHERE start_time < cutoff;
  DELETE FROM net._http_response    WHERE created < cutoff;
END;
$$;


--
-- Name: cleanup_pending_coupons(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_pending_coupons() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE n integer;
BEGIN
  UPDATE public.generated_coupons SET issue_status = 'issued' WHERE issue_status = 'pending' AND li_coupon_id IS NOT NULL;
  DELETE FROM public.generated_coupons WHERE issue_status = 'pending' AND li_coupon_id IS NULL AND created_at < now() - interval '15 minutes';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;


--
-- Name: cleanup_public_rate_limits(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.cleanup_public_rate_limits() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE n integer;
BEGIN
  DELETE FROM public.public_rate_limits WHERE window_start < now() - interval '1 day';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;


--
-- Name: clear_message_buffer(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.clear_message_buffer(_conversation_id uuid) RETURNS text[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _buffered_ids TEXT[];
BEGIN
  UPDATE public.conversations
  SET 
    buffered_message_ids = ARRAY[]::TEXT[],
    pending_ai_response_at = NULL,
    updated_at = NOW()
  WHERE id = _conversation_id
  RETURNING buffered_message_ids INTO _buffered_ids;
  
  RETURN _buffered_ids;
END;
$$;


--
-- Name: customer_key(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.customer_key(p_email text, p_phone text DEFAULT NULL::text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $$
  SELECT CASE
    WHEN p_email IS NOT NULL AND position('@' IN p_email) > 1 THEN lower(btrim(p_email))
    ELSE (
      SELECT CASE WHEN length(d) BETWEEN 10 AND 11 THEN '55' || d WHEN length(d) BETWEEN 12 AND 13 THEN d ELSE NULL END
      FROM (SELECT regexp_replace(regexp_replace(COALESCE(p_phone, ''), '\D', '', 'g'), '^0', '') AS d) x
    )
  END
$$;


--
-- Name: decrypt_secret(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.decrypt_secret(_ciphertext text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
DECLARE
  _key text;
BEGIN
  IF _ciphertext IS NULL OR _ciphertext = '' THEN
    RETURN NULL;
  END IF;
  
  SELECT decrypted_secret INTO _key
  FROM vault.decrypted_secrets
  WHERE name = 'TENANT_DATA_ENCRYPTION_KEY'
  LIMIT 1;
  
  IF _key IS NULL THEN
    RAISE EXCEPTION 'Encryption key not configured in vault';
  END IF;
  
  RETURN extensions.pgp_sym_decrypt(decode(_ciphertext, 'base64'), _key);
END;
$$;


--
-- Name: deduct_tokens(uuid, integer, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.deduct_tokens(_tenant_id uuid, _amount integer, _type text, _description text DEFAULT NULL::text, _reference_id text DEFAULT NULL::text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _current_balance integer;
  _new_balance integer;
BEGIN
  IF NOT public.caller_has_tenant(_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- Get current balance with lock
  SELECT balance INTO _current_balance
  FROM public.tenant_tokens
  WHERE tenant_id = _tenant_id
  FOR UPDATE;
  
  -- Check if tenant has tokens record
  IF _current_balance IS NULL THEN
    RETURN false;
  END IF;
  
  -- Check if enough tokens
  IF _current_balance < _amount THEN
    RETURN false;
  END IF;
  
  -- Calculate new balance
  _new_balance := _current_balance - _amount;
  
  -- Update balance
  UPDATE public.tenant_tokens
  SET balance = _new_balance, updated_at = now()
  WHERE tenant_id = _tenant_id;
  
  -- Record transaction
  INSERT INTO public.token_transactions (tenant_id, amount, type, description, reference_id, balance_after)
  VALUES (_tenant_id, -_amount, _type, _description, _reference_id, _new_balance);
  
  RETURN true;
END;
$$;


--
-- Name: delete_account_data(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_account_data(_user_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _owned_tenant_id uuid;
  _is_owner boolean := false;
  _logs text[] := ARRAY[]::text[];
BEGIN
  -- Check if user owns a tenant
  SELECT id INTO _owned_tenant_id
  FROM public.tenants
  WHERE owner_id = _user_id;

  _is_owner := (_owned_tenant_id IS NOT NULL);

  _logs := array_append(_logs, 'Iniciando exclusão transacional...');

  -- =========================================================
  -- STEP 1: Always remove memberships in OTHER tenants
  -- =========================================================
  IF _is_owner THEN
    -- Owner: remove from teams they don't own
    DELETE FROM public.member_permissions
    WHERE team_member_id IN (
      SELECT id FROM public.team_members
      WHERE user_id = _user_id AND tenant_id != _owned_tenant_id
    );
    DELETE FROM public.team_members
    WHERE user_id = _user_id AND tenant_id != _owned_tenant_id;
    _logs := array_append(_logs, 'Removido de equipes externas');
  ELSE
    -- Member-only: remove from ALL teams
    DELETE FROM public.member_permissions
    WHERE team_member_id IN (
      SELECT id FROM public.team_members WHERE user_id = _user_id
    );
    DELETE FROM public.team_members WHERE user_id = _user_id;
    _logs := array_append(_logs, 'Removido de todas as equipes');
  END IF;

  -- =========================================================
  -- STEP 2: If owner, delete the owned tenant (CASCADE handles 90+ tables)
  -- =========================================================
  IF _is_owner THEN
    DELETE FROM public.bling_webhook_events WHERE tenant_id = _owned_tenant_id;
    _logs := array_append(_logs, 'Webhook events limpos');

    DELETE FROM public.ai_assistant_configs 
    WHERE default_ai_agent_id IN (
      SELECT id FROM public.ai_agents WHERE tenant_id = _owned_tenant_id
    );
    _logs := array_append(_logs, 'AI configs limpos');

    DELETE FROM public.tenants WHERE id = _owned_tenant_id;
    _logs := array_append(_logs, 'Tenant e dados cascateados excluídos');
  END IF;

  -- =========================================================
  -- STEP 3: Always clean up profile and oauth
  -- =========================================================
  DELETE FROM public.profiles WHERE user_id = _user_id;
  _logs := array_append(_logs, 'Perfil excluído');

  DELETE FROM public.oauth_states WHERE user_id = _user_id;

  _logs := array_append(_logs, '✅ Dados excluídos com sucesso');

  RETURN jsonb_build_object(
    'success', true,
    'was_owner', _is_owner,
    'tenant_id', _owned_tenant_id,
    'logs', to_jsonb(_logs)
  );
END;
$$;


--
-- Name: delete_integration_cascade(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.delete_integration_cascade(p_integration_id uuid, p_tenant_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_li_customer_ids      uuid[];
  v_li_order_ids         uuid[];
  v_bling_order_ids      uuid[];
  v_conv_ids             uuid[];
  v_rfm_audience_ids     uuid[];
  v_channel_ids          uuid[];
  v_cashback_config_ids  uuid[];
  v_coupon_ids           uuid[];
BEGIN
  SET LOCAL statement_timeout = 0;

  IF NOT EXISTS (
    SELECT 1 FROM public.integrations
    WHERE id = p_integration_id AND tenant_id = p_tenant_id
  ) THEN
    RAISE EXCEPTION 'Integration not found or access denied';
  END IF;

  -- Self-referential FK
  UPDATE public.integrations
    SET store_integration_id = NULL
    WHERE store_integration_id = p_integration_id;

  -- Collect IDs for multi-level cascades
  SELECT array_agg(id) INTO v_li_customer_ids
    FROM public.li_customers WHERE integration_id = p_integration_id;

  SELECT array_agg(id) INTO v_li_order_ids
    FROM public.li_orders WHERE integration_id = p_integration_id;

  SELECT array_agg(id) INTO v_bling_order_ids
    FROM public.bling_orders WHERE integration_id = p_integration_id;

  SELECT array_agg(id) INTO v_conv_ids
    FROM public.conversations WHERE integration_id = p_integration_id;

  SELECT array_agg(id) INTO v_rfm_audience_ids
    FROM public.rfm_audiences WHERE integration_id = p_integration_id;

  SELECT array_agg(id) INTO v_channel_ids
    FROM public.whatsapp_channels WHERE integration_id = p_integration_id;

  SELECT array_agg(id) INTO v_cashback_config_ids
    FROM public.cashback_configs WHERE integration_id = p_integration_id;

  SELECT array_agg(id) INTO v_coupon_ids
    FROM public.generated_coupons WHERE integration_id = p_integration_id;

  -- NULL out secondary FK references on config tables

  UPDATE public.birthday_configs
    SET email_integration_id = NULL
    WHERE email_integration_id = p_integration_id;

  UPDATE public.birthday_configs
    SET whatsapp_integration_id = NULL
    WHERE whatsapp_integration_id = p_integration_id;

  UPDATE public.cashback_configs
    SET email_integration_id = NULL
    WHERE email_integration_id = p_integration_id;

  UPDATE public.cashback_configs
    SET whatsapp_integration_id = NULL
    WHERE whatsapp_integration_id = p_integration_id;

  UPDATE public.order_notification_configs
    SET email_integration_id = NULL
    WHERE email_integration_id = p_integration_id;

  UPDATE public.order_notification_configs
    SET whatsapp_integration_id = NULL
    WHERE whatsapp_integration_id = p_integration_id;

  UPDATE public.reactivation_configs
    SET whatsapp_integration_id = NULL
    WHERE whatsapp_integration_id = p_integration_id;

  -- Second-level: LI
  IF v_li_customer_ids IS NOT NULL THEN
  END IF;

  IF v_li_order_ids IS NOT NULL THEN
    DELETE FROM public.li_order_items WHERE order_id = ANY(v_li_order_ids);
  END IF;

  -- Second-level: Bling
  IF v_bling_order_ids IS NOT NULL THEN
    DELETE FROM public.bling_order_items WHERE order_id = ANY(v_bling_order_ids);
  END IF;

  -- Second-level: Conversations
  IF v_conv_ids IS NOT NULL THEN
    DELETE FROM public.messages           WHERE conversation_id = ANY(v_conv_ids);
    DELETE FROM public.conversation_tags  WHERE conversation_id = ANY(v_conv_ids);
  END IF;

  -- Second-level: RFM audiences
  IF v_rfm_audience_ids IS NOT NULL THEN
    DELETE FROM public.rfm_audience_members WHERE audience_id = ANY(v_rfm_audience_ids);
  END IF;

  -- Second-level: WhatsApp channels
  IF v_channel_ids IS NOT NULL THEN
    DELETE FROM public.outbound_queue WHERE channel_id = ANY(v_channel_ids);
    DELETE FROM public.webhook_events  WHERE channel_id = ANY(v_channel_ids);
  END IF;

  -- Second-level: Cashback (executions → reminders → configs/coupons)
  IF v_cashback_config_ids IS NOT NULL OR v_coupon_ids IS NOT NULL THEN
    DELETE FROM public.cashback_executions
      WHERE (v_cashback_config_ids IS NOT NULL AND config_id = ANY(v_cashback_config_ids))
         OR (v_coupon_ids IS NOT NULL AND coupon_id = ANY(v_coupon_ids));

    DELETE FROM public.cashback_reminders
      WHERE (v_cashback_config_ids IS NOT NULL AND config_id = ANY(v_cashback_config_ids))
         OR (v_coupon_ids IS NOT NULL AND coupon_id = ANY(v_coupon_ids));
  END IF;

  -- Direct deletes — children before parents

  -- LI
  DELETE FROM public.li_orders           WHERE integration_id = p_integration_id;
  DELETE FROM public.li_customers        WHERE integration_id = p_integration_id;
  DELETE FROM public.li_products         WHERE integration_id = p_integration_id;
  DELETE FROM public.li_sync_state       WHERE integration_id = p_integration_id;
  DELETE FROM public.li_webhook_events   WHERE integration_id = p_integration_id;

  -- Bling
  DELETE FROM public.bling_orders        WHERE integration_id = p_integration_id;
  DELETE FROM public.bling_customers     WHERE integration_id = p_integration_id;
  DELETE FROM public.bling_products      WHERE integration_id = p_integration_id;
  DELETE FROM public.bling_code_mappings WHERE integration_id = p_integration_id;
  DELETE FROM public.bling_situacoes     WHERE integration_id = p_integration_id;
  DELETE FROM public.bling_sync_jobs     WHERE integration_id = p_integration_id;
  DELETE FROM public.bling_sync_logs     WHERE integration_id = p_integration_id;

  -- Melhor Envio
  DELETE FROM public.me_auto_sync_configs WHERE integration_id = p_integration_id;
  DELETE FROM public.me_shipments         WHERE integration_id = p_integration_id;
  DELETE FROM public.me_sync_jobs         WHERE integration_id = p_integration_id;

  -- Conversations / channels
  DELETE FROM public.conversations     WHERE integration_id = p_integration_id;
  DELETE FROM public.whatsapp_channels WHERE integration_id = p_integration_id;
  DELETE FROM public.inboxes           WHERE integration_id = p_integration_id;
  DELETE FROM public.leads             WHERE integration_id = p_integration_id;

  -- RFM
  DELETE FROM public.rfm_audiences                   WHERE integration_id = p_integration_id;
  DELETE FROM public.rfm_alerts                      WHERE integration_id = p_integration_id;
  DELETE FROM public.customer_rfm_snapshots          WHERE integration_id = p_integration_id;
  DELETE FROM public.customer_rfm_category_snapshots WHERE integration_id = p_integration_id;

  -- Cashback / coupons (reminders and executions already deleted above)
  DELETE FROM public.cashback_configs  WHERE integration_id = p_integration_id;
  DELETE FROM public.generated_coupons WHERE integration_id = p_integration_id;

  -- Campaigns / email
  DELETE FROM public.bulk_campaigns           WHERE whatsapp_integration_id = p_integration_id;
  DELETE FROM public.email_campaigns          WHERE email_integration_id    = p_integration_id;
  DELETE FROM public.email_integration_senders WHERE integration_id         = p_integration_id;

  -- Configs
  DELETE FROM public.ai_agents                  WHERE store_integration_id = p_integration_id;
  DELETE FROM public.birthday_configs           WHERE integration_id = p_integration_id;
  DELETE FROM public.order_notification_configs WHERE integration_id = p_integration_id;
  DELETE FROM public.reactivation_configs       WHERE integration_id = p_integration_id;

  -- Finally the integration itself
  DELETE FROM public.integrations
    WHERE id = p_integration_id AND tenant_id = p_tenant_id;

END;
$$;


--
-- Name: email_send_watchdog(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.email_send_watchdog() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  r record;
  v_count integer := 0;
BEGIN
  IF NOT public.caller_is_trusted() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  PERFORM public.requeue_stuck_email_sends();
  FOR r IN
    SELECT c.id FROM public.email_campaigns c
     WHERE c.status = 'sending'
       AND (c.send_lease_until IS NULL OR c.send_lease_until < now())
       AND EXISTS (SELECT 1 FROM public.email_send_queue q WHERE q.campaign_id = c.id AND q.status = 'pending')
  LOOP
    PERFORM net.http_post(
      url := public.functions_base_url() || '/functions/v1/email-campaign-send',
      headers := public.get_internal_headers(),
      body := jsonb_build_object('campaign_id', r.id, 'action', 'resume'),
      timeout_milliseconds := 10000
    );
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$$;


--
-- Name: emit_order_ingested(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.emit_order_ingested() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.tenant_id IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.status_name IS NOT DISTINCT FROM OLD.status_name THEN RETURN NEW; END IF;
  INSERT INTO public.domain_events (tenant_id, event_type, ref_id, payload)
  VALUES (NEW.tenant_id, 'order_ingested', NEW.id, jsonb_build_object(
    'order_number', NEW.order_number, 'status_name', NEW.status_name,
    'prev_status_name', CASE WHEN TG_OP = 'UPDATE' THEN OLD.status_name ELSE NULL END,
    'is_new', TG_OP = 'INSERT', 'integration_id', NEW.integration_id));
  RETURN NEW;
END;
$$;


--
-- Name: encrypt_ai_credentials(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.encrypt_ai_credentials() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
DECLARE
  _test text;
BEGIN
  IF NEW.api_key_encrypted IS NOT NULL AND NEW.api_key_encrypted != '' THEN
    -- Check if already encrypted (pgcrypto produces specific header bytes)
    BEGIN
      _test := public.decrypt_secret(NEW.api_key_encrypted);
      -- If decryption succeeds, it's already encrypted — leave it
    EXCEPTION WHEN OTHERS THEN
      -- Not encrypted yet (probably btoa or plaintext) — encrypt it
      BEGIN
        -- Try to decode as base64 first (btoa legacy)
        NEW.api_key_encrypted := public.encrypt_secret(
          convert_from(decode(NEW.api_key_encrypted, 'base64'), 'UTF8')
        );
      EXCEPTION WHEN OTHERS THEN
        -- Not valid base64, treat as plaintext
        NEW.api_key_encrypted := public.encrypt_secret(NEW.api_key_encrypted);
      END;
    END;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: encrypt_bling_tokens(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.encrypt_bling_tokens() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
BEGIN
  IF NEW.access_token IS NOT NULL AND NEW.access_token != '' THEN
    IF OLD IS NULL OR NEW.access_token IS DISTINCT FROM OLD.access_token THEN
      NEW.access_token_encrypted := public.encrypt_secret(NEW.access_token);
      NEW.access_token := ''; -- Clear plaintext
    END IF;
  END IF;
  IF NEW.refresh_token IS NOT NULL AND NEW.refresh_token != '' THEN
    IF OLD IS NULL OR NEW.refresh_token IS DISTINCT FROM OLD.refresh_token THEN
      NEW.refresh_token_encrypted := public.encrypt_secret(NEW.refresh_token);
      NEW.refresh_token := ''; -- Clear plaintext
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: encrypt_email_smtp_password(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.encrypt_email_smtp_password() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
BEGIN
  IF NEW.smtp_password IS NOT NULL AND NEW.smtp_password != '' THEN
    IF OLD IS NULL OR NEW.smtp_password IS DISTINCT FROM OLD.smtp_password THEN
      NEW.smtp_password_encrypted := public.encrypt_secret(NEW.smtp_password);
      NEW.smtp_password := ''; -- Clear plaintext
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: encrypt_melhor_envio_tokens(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.encrypt_melhor_envio_tokens() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
BEGIN
  IF NEW.access_token IS NOT NULL AND NEW.access_token != '' THEN
    IF OLD IS NULL OR NEW.access_token IS DISTINCT FROM OLD.access_token THEN
      NEW.access_token_encrypted := public.encrypt_secret(NEW.access_token);
      NEW.access_token := ''; -- Clear plaintext
    END IF;
  END IF;
  IF NEW.refresh_token IS NOT NULL AND NEW.refresh_token != '' THEN
    IF OLD IS NULL OR NEW.refresh_token IS DISTINCT FROM OLD.refresh_token THEN
      NEW.refresh_token_encrypted := public.encrypt_secret(NEW.refresh_token);
      NEW.refresh_token := ''; -- Clear plaintext
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: encrypt_nuvemshop_tokens(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.encrypt_nuvemshop_tokens() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
BEGIN
  IF NEW.access_token IS NOT NULL AND NEW.access_token != '' THEN
    IF OLD IS NULL OR NEW.access_token IS DISTINCT FROM OLD.access_token THEN
      NEW.access_token_encrypted := public.encrypt_secret(NEW.access_token);
      NEW.access_token := '';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: encrypt_secret(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.encrypt_secret(_plaintext text) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
DECLARE
  _key text;
BEGIN
  SELECT decrypted_secret INTO _key
  FROM vault.decrypted_secrets
  WHERE name = 'TENANT_DATA_ENCRYPTION_KEY'
  LIMIT 1;
  
  IF _key IS NULL THEN
    RAISE EXCEPTION 'Encryption key not configured in vault';
  END IF;
  
  RETURN encode(extensions.pgp_sym_encrypt(_plaintext, _key), 'base64');
END;
$$;


--
-- Name: enqueue_li_unsubscribe(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.enqueue_li_unsubscribe() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF COALESCE(NEW.source, '') = 'li_newsletter' THEN RETURN NEW; END IF;
  IF NOT COALESCE((SELECT s.sync_unsubscribes FROM public.li_marketing_settings s WHERE s.tenant_id = NEW.tenant_id), true) THEN RETURN NEW; END IF;
  INSERT INTO public.li_marketing_outbox (tenant_id, integration_id, kind, payload)
  SELECT NEW.tenant_id, i.id, 'unsubscribe', jsonb_build_object('email', NEW.email, 'reason', NEW.reason)
  FROM public.integrations i WHERE i.tenant_id = NEW.tenant_id AND i.type = 'loja_integrada' AND i.status = 'connected';
  RETURN NEW;
END;
$$;


--
-- Name: estimate_email_audience(text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.estimate_email_audience(_audience_type text, _audience_reference jsonb DEFAULT '{}'::jsonb) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _tenant_id uuid;
  _seg_id uuid;
  _rfm_audience_id uuid;
  _ref jsonb := COALESCE(_audience_reference, '{}'::jsonb);
  _filters jsonb := COALESCE(_audience_reference->'filters', '{}'::jsonb);
  _integration_id uuid;
  _tag_ids uuid[];
  _name_contains text;
  _email_contains text;
  _phone_contains text;
  _doc_contains text;
  _updated_from timestamptz;
  _updated_to timestamptz;
  _emails text[];
  _days int;
  _total int := 0;
  _suppressed int := 0;
BEGIN
  _tenant_id := public.get_user_tenant_id(auth.uid());
  IF _tenant_id IS NULL THEN
    RAISE EXCEPTION 'Tenant not found';
  END IF;

  IF _audience_type = 'segment' THEN
    _seg_id := NULLIF(_ref->>'segment_id', '')::uuid;
    IF _seg_id IS NULL THEN
      RAISE EXCEPTION 'segment_id is required';
    END IF;
    SELECT filters INTO _filters
    FROM public.crm_segments
    WHERE id = _seg_id AND tenant_id = _tenant_id;
    IF _filters IS NULL THEN
      RAISE EXCEPTION 'segment not found';
    END IF;
  END IF;

  IF _audience_type = 'newsletter' THEN
    _days := LEAST(GREATEST(COALESCE(NULLIF(_ref->>'days', '')::int, 30), 1), 365);
    WITH candidates AS (
      SELECT DISTINCT n.email FROM public.li_newsletter_subscribers n
      WHERE n.tenant_id = _tenant_id AND NOT n.is_baseline AND n.removed_at IS NULL AND n.first_seen_at >= now() - make_interval(days => _days)
    ), suppressed AS (
      SELECT count(*)::int AS cnt FROM candidates c
      JOIN public.email_suppression_list s ON s.tenant_id = _tenant_id AND lower(s.email) = c.email
        AND s.reason IN ('unsubscribed','bounced','complained','invalid','blocked')
    )
    SELECT (SELECT count(*)::int FROM candidates), (SELECT cnt FROM suppressed) INTO _total, _suppressed;
    RETURN jsonb_build_object('total_with_email', _total, 'suppressed', _suppressed, 'eligible', GREATEST(_total - _suppressed, 0));
  END IF;

  IF _audience_type = 'rfm' THEN
    _rfm_audience_id := NULLIF(_ref->>'rfm_audience_id', '')::uuid;
    IF _rfm_audience_id IS NULL THEN
      RAISE EXCEPTION 'rfm_audience_id is required';
    END IF;
    WITH rfm_emails AS (
      SELECT DISTINCT lower(trim(s.customer_email)) AS email
      FROM public.rfm_audience_members am
      JOIN public.customer_rfm_snapshots s ON s.id = am.snapshot_id
      WHERE am.audience_id = _rfm_audience_id AND am.tenant_id = _tenant_id
        AND s.customer_email IS NOT NULL
    ), suppressed AS (
      SELECT count(*)::int AS cnt FROM rfm_emails e
      JOIN public.email_suppression_list sl ON sl.tenant_id = _tenant_id AND lower(sl.email) = e.email
        AND sl.reason IN ('unsubscribed','bounced','complained','invalid','blocked')
    )
    SELECT (SELECT count(*)::int FROM rfm_emails WHERE email IS NOT NULL AND email <> ''),
           (SELECT cnt FROM suppressed) INTO _total, _suppressed;
    RETURN jsonb_build_object('total_with_email', _total, 'suppressed', _suppressed, 'eligible', GREATEST(_total - _suppressed, 0));
  END IF;

  IF _audience_type = 'manual' THEN
    SELECT COALESCE(array_agg(value::text), ARRAY[]::text[]) INTO _emails
    FROM jsonb_array_elements_text(COALESCE(_ref->'emails', '[]'::jsonb));
    WITH candidates AS (
      SELECT DISTINCT lower(trim(e)) AS email FROM unnest(_emails) e WHERE e IS NOT NULL AND trim(e) <> ''
    ), suppressed AS (
      SELECT count(*)::int AS cnt FROM candidates c
      JOIN public.email_suppression_list s ON s.tenant_id = _tenant_id AND lower(s.email) = c.email
        AND s.reason IN ('unsubscribed','bounced','complained','invalid','blocked')
    )
    SELECT (SELECT count(*)::int FROM candidates), (SELECT cnt FROM suppressed) INTO _total, _suppressed;
    RETURN jsonb_build_object('total_with_email', _total, 'suppressed', _suppressed, 'eligible', GREATEST(_total - _suppressed, 0));
  END IF;

  -- all / filters / custom / segment all use filter-based resolution
  _integration_id := NULLIF(_filters->>'integration_id', '')::uuid;
  IF jsonb_typeof(_filters->'tag_ids') = 'array' THEN
    SELECT COALESCE(array_agg(value::uuid), ARRAY[]::uuid[]) INTO _tag_ids FROM jsonb_array_elements_text(_filters->'tag_ids');
  ELSE _tag_ids := NULL; END IF;
  _name_contains := NULLIF(_filters->>'name_contains', '');
  _email_contains := NULLIF(_filters->>'email_contains', '');
  _phone_contains := NULLIF(_filters->>'phone_contains', '');
  _doc_contains := NULLIF(_filters->>'doc_contains', '');
  _updated_from := NULLIF(_filters->>'updated_from', '')::timestamptz;
  _updated_to := NULLIF(_filters->>'updated_to', '')::timestamptz;

  WITH candidates AS (
    SELECT DISTINCT lower(c.email) AS email FROM public.li_customers c
    WHERE c.tenant_id = _tenant_id AND c.email IS NOT NULL
      AND (_integration_id IS NULL OR c.integration_id = _integration_id)
      AND (_name_contains IS NULL OR c.name ILIKE '%' || _name_contains || '%')
      AND (_email_contains IS NULL OR c.email ILIKE '%' || _email_contains || '%')
      AND (_phone_contains IS NULL OR c.phone ILIKE '%' || _phone_contains || '%')
      AND (_doc_contains IS NULL OR c.doc ILIKE '%' || _doc_contains || '%')
      AND (_updated_from IS NULL OR c.updated_at_local >= _updated_from)
      AND (_updated_to IS NULL OR c.updated_at_local <= _updated_to)
      AND (_tag_ids IS NULL OR EXISTS (
        SELECT 1 FROM public.customer_tags ct WHERE ct.tenant_id = _tenant_id AND ct.customer_id = c.id AND ct.tag_id = ANY(_tag_ids)
      ))
    UNION
    SELECT DISTINCT lower(bc.email) AS email FROM public.bling_customers bc
    WHERE bc.tenant_id = _tenant_id AND bc.email IS NOT NULL
      AND (_integration_id IS NULL OR bc.integration_id = _integration_id)
      AND (_name_contains IS NULL OR bc.nome ILIKE '%' || _name_contains || '%')
      AND (_email_contains IS NULL OR bc.email ILIKE '%' || _email_contains || '%')
      AND (_phone_contains IS NULL OR bc.celular ILIKE '%' || _phone_contains || '%' OR bc.telefone ILIKE '%' || _phone_contains || '%')
      AND (_doc_contains IS NULL OR bc.cpf_cnpj ILIKE '%' || _doc_contains || '%')
  ), suppressed AS (
    SELECT count(*)::int AS cnt FROM candidates cand
    JOIN public.email_suppression_list s ON s.tenant_id = _tenant_id AND lower(s.email) = cand.email
      AND s.reason IN ('unsubscribed','bounced','complained','invalid','blocked')
  )
  SELECT (SELECT count(*)::int FROM candidates), (SELECT cnt FROM suppressed) INTO _total, _suppressed;

  RETURN jsonb_build_object('total_with_email', _total, 'suppressed', _suppressed, 'eligible', GREATEST(_total - _suppressed, 0));
END;
$$;


--
-- Name: finish_push_outbox(bigint, jsonb, boolean, uuid[], uuid[], jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.finish_push_outbox(_id bigint, _result jsonb, _retry boolean DEFAULT false, _ok uuid[] DEFAULT '{}'::uuid[], _gone uuid[] DEFAULT '{}'::uuid[], _failed jsonb DEFAULT '[]'::jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: functions_base_url(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.functions_base_url() RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT coalesce(nullif(current_setting('app.settings.functions_url', true), ''), 'https://api.spypro.com.br');
$$;


--
-- Name: ga4_origin_channel(text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.ga4_origin_channel(_source text, _medium text, _campaign text, _channel_group text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO ''
    AS $_$
  SELECT CASE
    WHEN c LIKE 'crm-aniversario%' THEN 'aniversario'
    WHEN c LIKE 'crm-cashback%' THEN 'cashback'
    WHEN c LIKE 'crm-reativacao%' THEN 'reativacao'
    WHEN c LIKE 'crm-disparo%' THEN 'disparo'
    WHEN c ~ '-crm$' THEN 'recuperacao'
    WHEN c ~ '^(carrinho|produto|pedido)-abandonad' THEN 'loja_automatica'
    WHEN s LIKE '%google%' AND m IN ('cpc', 'ppc', 'paid') THEN 'google_ads'
    WHEN g = 'organic shopping' THEN 'google_shopping'
    WHEN g = 'organic search' OR m = 'organic' THEN 'busca_gratis'
    WHEN s LIKE '%instagram%' THEN 'instagram'
    WHEN g IN ('organic social', 'paid social') THEN 'rede_social'
    WHEN g = 'email' OR m = 'email' THEN 'email'
    WHEN s LIKE '%whatsapp%' OR s LIKE '%wa.me%' THEN 'whatsapp_link'
    WHEN g = 'referral' OR m = 'referral' THEN 'outro_site'
    WHEN m IN ('cpc', 'ppc', 'paid', 'display') THEN 'outro_link'
  END
  FROM (SELECT lower(coalesce(_source, '')) AS s, lower(coalesce(_medium, '')) AS m,
               lower(coalesce(_campaign, '')) AS c, lower(coalesce(_channel_group, '')) AS g) x
$_$;


--
-- Name: get_ab_winner_candidates(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_ab_winner_candidates() RETURNS TABLE(w_id uuid, tenant_id uuid, a_id uuid, a_subject text, a_sent integer, a_opens integer, a_clicks integer, b_id uuid, b_subject text, b_sent integer, b_opens integer, b_clicks integer)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT w.id, w.tenant_id,
         a.id, a.subject, COALESCE(a.total_sent, 0),
         (SELECT count(DISTINCT lower(btrim(e.recipient_email)))::int FROM public.email_events e WHERE e.campaign_id = a.id AND e.event_type = 'open'),
         (SELECT count(DISTINCT lower(btrim(e.recipient_email)))::int FROM public.email_events e WHERE e.campaign_id = a.id AND e.event_type = 'click'),
         b.id, b.subject, COALESCE(b.total_sent, 0),
         (SELECT count(DISTINCT lower(btrim(e.recipient_email)))::int FROM public.email_events e WHERE e.campaign_id = b.id AND e.event_type = 'open'),
         (SELECT count(DISTINCT lower(btrim(e.recipient_email)))::int FROM public.email_events e WHERE e.campaign_id = b.id AND e.event_type = 'click')
  FROM public.email_campaigns w
  JOIN public.email_campaigns a ON a.ab_test_id = w.ab_test_id AND a.ab_variant = 'A' AND a.status::text = 'sent'
  JOIN public.email_campaigns b ON b.ab_test_id = w.ab_test_id AND b.ab_variant = 'B' AND b.status::text = 'sent'
  WHERE w.ab_variant = 'W' AND w.ab_auto_winner AND w.status::text = 'draft' AND w.ab_winner_decided_at IS NULL
    AND GREATEST(COALESCE(a.sent_at, a.completed_at), COALESCE(b.sent_at, b.completed_at))
        + make_interval(hours => COALESCE(w.ab_winner_hours, 4)) <= now();
$$;


--
-- Name: get_abandonment_funnel(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_abandonment_funnel(p_tenant_id uuid, p_days integer DEFAULT 30) RETURNS TABLE(kind text, captured integer, with_contact integer, contacted integer, opened integer, clicked integer, recovered_ours integer, recovered_other integer, revenue_ours numeric, whatsapp_sent integer)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT public.caller_has_tenant(p_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT k.kind,
    (SELECT count(*)::int FROM public.li_abandonment_campaigns a WHERE a.tenant_id = p_tenant_id AND a.kind = k.kind AND a.event_at >= now() - make_interval(days => p_days)),
    (SELECT count(*)::int FROM public.li_abandonment_campaigns a WHERE a.tenant_id = p_tenant_id AND a.kind = k.kind AND a.event_at >= now() - make_interval(days => p_days) AND (a.recipient_email IS NOT NULL OR a.recipient_phone IS NOT NULL)),
    (SELECT count(DISTINCT s.abandonment_id)::int FROM public.abandonment_flow_sends s WHERE s.tenant_id = p_tenant_id AND s.kind = k.kind AND s.status = 'sent' AND s.sent_at >= now() - make_interval(days => p_days)),
    (SELECT count(DISTINCT s.abandonment_id)::int FROM public.abandonment_flow_sends s
       JOIN public.li_abandonment_campaigns a ON a.id = s.abandonment_id
       JOIN public.email_events e ON e.campaign_id = s.flow_campaign_id AND e.event_type = 'open' AND lower(btrim(e.recipient_email)) = lower(btrim(a.recipient_email))
      WHERE s.tenant_id = p_tenant_id AND s.kind = k.kind AND s.channel = 'email' AND s.status = 'sent' AND s.sent_at >= now() - make_interval(days => p_days)),
    (SELECT count(DISTINCT s.abandonment_id)::int FROM public.abandonment_flow_sends s
       JOIN public.li_abandonment_campaigns a ON a.id = s.abandonment_id
       JOIN public.email_events e ON e.campaign_id = s.flow_campaign_id AND e.event_type = 'click' AND lower(btrim(e.recipient_email)) = lower(btrim(a.recipient_email))
      WHERE s.tenant_id = p_tenant_id AND s.kind = k.kind AND s.channel = 'email' AND s.status = 'sent' AND s.sent_at >= now() - make_interval(days => p_days)),
    (SELECT count(*)::int FROM public.li_abandonment_campaigns a WHERE a.tenant_id = p_tenant_id AND a.kind = k.kind AND a.recovered_via = 'ours' AND a.event_at >= now() - make_interval(days => p_days)),
    (SELECT count(*)::int FROM public.li_abandonment_campaigns a WHERE a.tenant_id = p_tenant_id AND a.kind = k.kind AND a.recovered_via = 'other' AND a.event_at >= now() - make_interval(days => p_days)),
    (SELECT COALESCE(sum(a.recovered_total), 0) FROM public.li_abandonment_campaigns a WHERE a.tenant_id = p_tenant_id AND a.kind = k.kind AND a.recovered_via = 'ours' AND a.event_at >= now() - make_interval(days => p_days)),
    (SELECT count(*)::int FROM public.abandonment_flow_sends s WHERE s.tenant_id = p_tenant_id AND s.kind = k.kind AND s.channel = 'whatsapp' AND s.status = 'sent' AND s.sent_at >= now() - make_interval(days => p_days))
  FROM (VALUES ('cart'), ('browse'), ('order'), ('welcome')) AS k(kind);
END;
$$;


--
-- Name: get_atendimento_health(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_atendimento_health(p_tenant uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE r jsonb;
BEGIN
  IF NOT public.caller_has_tenant(p_tenant) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'pending_handoff', (SELECT count(*) FROM conversations WHERE tenant_id = p_tenant AND status = 'pending' AND closed_at IS NULL AND assigned_to IS NULL),
    'oldest_handoff_minutes', (SELECT coalesce(floor(extract(epoch FROM now() - min(last_message_at)) / 60), 0)::int FROM conversations WHERE tenant_id = p_tenant AND status = 'pending' AND closed_at IS NULL AND assigned_to IS NULL),
    'queued_over_5min', (SELECT count(*) FROM messages WHERE tenant_id = p_tenant AND status = 'queued' AND created_at < now() - interval '5 minutes' AND created_at > now() - interval '2 days'),
    'stuck_in_queue', (SELECT count(*) FROM outbound_queue WHERE tenant_id = p_tenant AND ((status = 'processing' AND locked_at < now() - interval '10 minutes') OR (status IN ('pending','failed') AND next_retry_at < now() - interval '10 minutes'))),
    'failed_messages_24h', (SELECT count(*) FROM messages WHERE tenant_id = p_tenant AND status = 'failed' AND created_at > now() - interval '24 hours'),
    'dead_letters_24h', (SELECT count(*) FROM outbound_queue WHERE tenant_id = p_tenant AND status = 'dead' AND created_at > now() - interval '24 hours'),
    'duplicate_suspects_24h', (SELECT count(*) FROM (
        SELECT 1 FROM messages WHERE tenant_id = p_tenant AND direction = 'outbound' AND created_at > now() - interval '24 hours'
        GROUP BY conversation_id, content HAVING count(*) > 1 AND max(created_at) - min(created_at) < interval '60 seconds') d),
    'circuit_open', EXISTS (SELECT 1 FROM circuit_breaker_state WHERE tenant_id = p_tenant AND state = 'open'),
    'checked_at', now()
  ) INTO r;
  RETURN r;
END;
$$;


--
-- Name: get_best_send_days(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_best_send_days(p_tenant_id uuid) RETURNS TABLE(day_of_week integer, open_count bigint)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_catalog'
    AS $$
  SELECT
    EXTRACT(DOW FROM created_at AT TIME ZONE 'America/Sao_Paulo')::INTEGER,
    COUNT(*)
  FROM public.email_events
  WHERE public.caller_has_tenant(p_tenant_id) AND tenant_id = p_tenant_id
    AND event_type = 'open'
    AND created_at >= NOW() - INTERVAL '90 days'
  GROUP BY 1
  ORDER BY COUNT(*) DESC;
$$;


--
-- Name: get_best_send_hours(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_best_send_hours(p_tenant_id uuid) RETURNS TABLE(hour_of_day integer, open_count bigint)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_catalog'
    AS $$
  SELECT
    EXTRACT(HOUR FROM created_at AT TIME ZONE 'America/Sao_Paulo')::INTEGER,
    COUNT(*)
  FROM public.email_events
  WHERE public.caller_has_tenant(p_tenant_id) AND tenant_id = p_tenant_id
    AND event_type = 'open'
    AND created_at >= NOW() - INTERVAL '90 days'
  GROUP BY 1
  ORDER BY COUNT(*) DESC;
$$;


--
-- Name: get_birthday_buyers_preview(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_birthday_buyers_preview(p_integration_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_tenant uuid;
  v_type text;
  v_result jsonb;
BEGIN
  SELECT i.tenant_id, i.type INTO v_tenant, v_type FROM public.integrations i WHERE i.id = p_integration_id;
  IF v_tenant IS NULL OR NOT public.caller_has_tenant(v_tenant) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_type = 'loja_integrada' THEN
    WITH c AS (
      SELECT lc.id, lower(btrim(lc.email)) AS em
        FROM public.li_customers lc
       WHERE lc.integration_id = p_integration_id
         AND coalesce(lc.raw_json->>'data_nascimento', '') <> ''
    ), sales AS (
      SELECT o.customer_id, lower(btrim(o.raw_json->'cliente'->>'email')) AS em, o.created_at_remote AS at
        FROM public.li_orders o
       WHERE o.tenant_id = v_tenant
         AND o.created_at_remote > now() - interval '120 months'
         AND public.li_status_is_sale(o.status_name)
    ), by_id AS (
      SELECT customer_id, max(at) AS lb FROM sales WHERE customer_id IS NOT NULL GROUP BY 1
    ), by_em AS (
      SELECT em, max(at) AS lb FROM sales WHERE coalesce(em, '') <> '' GROUP BY 1
    ), last_buy AS (
      SELECT c.id, greatest(bi.lb, be.lb) AS lb
        FROM c
        LEFT JOIN by_id bi ON bi.customer_id = c.id
        LEFT JOIN by_em be ON be.em = c.em AND coalesce(c.em, '') <> ''
    )
    SELECT jsonb_build_object(
      'with_birthday', count(*),
      'months', jsonb_build_object(
        '6',  count(*) FILTER (WHERE lb > now() - interval '6 months'),
        '12', count(*) FILTER (WHERE lb > now() - interval '12 months'),
        '24', count(*) FILTER (WHERE lb > now() - interval '24 months'),
        '36', count(*) FILTER (WHERE lb > now() - interval '36 months'),
        '48', count(*) FILTER (WHERE lb > now() - interval '48 months')))
      INTO v_result
      FROM last_buy;
  ELSIF v_type IN ('bling', 'bling_v3') THEN
    WITH c AS (
      SELECT bc.bling_id, lower(btrim(bc.email)) AS em
        FROM public.bling_customers bc
       WHERE bc.integration_id = p_integration_id
         AND bc.data_nascimento IS NOT NULL
    ), sales AS (
      SELECT b.cliente_id, lower(btrim(b.cliente_email)) AS em, b.data_criacao AS at
        FROM public.bling_orders b
       WHERE b.tenant_id = v_tenant
         AND b.data_criacao > now() - interval '120 months'
         AND public.bling_status_is_sale(b.integration_id, b.situacao_id::bigint)
         AND NOT public.bling_order_is_li_copy(b.tenant_id, b.numero_loja)
    ), by_id AS (
      SELECT cliente_id, max(at) AS lb FROM sales WHERE cliente_id IS NOT NULL GROUP BY 1
    ), by_em AS (
      SELECT em, max(at) AS lb FROM sales WHERE coalesce(em, '') <> '' GROUP BY 1
    ), last_buy AS (
      SELECT greatest(bi.lb, be.lb) AS lb
        FROM c
        LEFT JOIN by_id bi ON bi.cliente_id = c.bling_id
        LEFT JOIN by_em be ON be.em = c.em AND coalesce(c.em, '') <> ''
    )
    SELECT jsonb_build_object(
      'with_birthday', count(*),
      'months', jsonb_build_object(
        '6',  count(*) FILTER (WHERE lb > now() - interval '6 months'),
        '12', count(*) FILTER (WHERE lb > now() - interval '12 months'),
        '24', count(*) FILTER (WHERE lb > now() - interval '24 months'),
        '36', count(*) FILTER (WHERE lb > now() - interval '36 months'),
        '48', count(*) FILTER (WHERE lb > now() - interval '48 months')))
      INTO v_result
      FROM last_buy;
  ELSE
    v_result := jsonb_build_object('with_birthday', 0, 'months', '{}'::jsonb);
  END IF;

  RETURN v_result;
END;
$$;


--
-- Name: get_bulk_daily_usage(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_bulk_daily_usage(_campaign_id uuid) RETURNS TABLE(sent_today integer, days_before integer)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  WITH c AS (SELECT whatsapp_integration_id AS wid FROM bulk_campaigns WHERE id = _campaign_id),
  today AS (SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date AS d)
  SELECT
    (SELECT count(*)::int FROM campaign_contacts cc JOIN bulk_campaigns bc ON bc.id = cc.campaign_id, c, today
      WHERE bc.whatsapp_integration_id = c.wid AND cc.status = 'sent'
        AND cc.sent_at >= (today.d::timestamp AT TIME ZONE 'America/Sao_Paulo')),
    (SELECT count(DISTINCT (cc.sent_at AT TIME ZONE 'America/Sao_Paulo')::date)::int FROM campaign_contacts cc, today
      WHERE cc.campaign_id = _campaign_id AND cc.status = 'sent'
        AND cc.sent_at < (today.d::timestamp AT TIME ZONE 'America/Sao_Paulo'))
$$;


--
-- Name: get_bulk_daily_usage(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_bulk_daily_usage(_campaign_id uuid, _integration_id uuid) RETURNS TABLE(sent_today integer, days_before integer)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  WITH today AS (SELECT ((now() AT TIME ZONE 'America/Sao_Paulo')::date::timestamp AT TIME ZONE 'America/Sao_Paulo') AS t0)
  SELECT
    (SELECT count(*)::int FROM campaign_contacts cc, today
      WHERE cc.sent_integration_id = _integration_id AND cc.status = 'sent' AND cc.sent_at >= today.t0),
    (SELECT count(DISTINCT (cc.sent_at AT TIME ZONE 'America/Sao_Paulo')::date)::int FROM campaign_contacts cc, today
      WHERE cc.campaign_id = _campaign_id AND cc.status = 'sent' AND cc.sent_at < today.t0)
$$;


--
-- Name: get_cashback_statement(text, text, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_cashback_statement(p_search text DEFAULT NULL::text, p_status text DEFAULT NULL::text, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0) RETURNS TABLE(id uuid, order_number text, customer_name text, customer_email text, customer_phone text, base_amount numeric, credit_amount numeric, display_status text, release_at timestamp with time zone, coupon_code text, expires_at timestamp with time zone, used_at timestamp with time zone, used_order_value numeric, skip_reason text, created_at timestamp with time zone)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  WITH x AS (
    SELECT c.id, c.order_number, c.customer_name, c.customer_email, c.customer_phone, c.base_amount, c.credit_amount,
      c.release_at, g.coupon_code, g.expires_at, g.used_at, g.used_order_value, c.skip_reason, c.created_at,
      CASE
        WHEN c.status = 'released' AND g.used_at IS NOT NULL THEN 'used'
        WHEN c.status = 'released' AND g.expires_at IS NOT NULL AND g.expires_at < now() THEN 'expired'
        WHEN c.status = 'released' THEN 'available'
        WHEN c.status = 'releasing' THEN 'pending'
        ELSE c.status
      END AS display_status
    FROM public.cashback_credits c
    LEFT JOIN public.generated_coupons g ON g.id = c.coupon_id
    WHERE c.tenant_id = (SELECT public.get_user_tenant_id((SELECT auth.uid())))
      AND (p_search IS NULL OR p_search = '' OR c.customer_name ILIKE '%' || p_search || '%' OR c.customer_email ILIKE '%' || p_search || '%'
           OR c.customer_phone ILIKE '%' || p_search || '%' OR c.order_number = p_search OR g.coupon_code ILIKE p_search)
  )
  SELECT x.id, x.order_number, x.customer_name, x.customer_email, x.customer_phone, x.base_amount, x.credit_amount,
         x.display_status, x.release_at, x.coupon_code, x.expires_at, x.used_at, x.used_order_value, x.skip_reason, x.created_at
  FROM x
  WHERE p_status IS NULL OR p_status = '' OR x.display_status = p_status
  ORDER BY x.created_at DESC
  LIMIT LEAST(GREATEST(p_limit, 1), 500) OFFSET GREATEST(p_offset, 0);
$$;


--
-- Name: get_cashback_totals(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_cashback_totals() RETURNS TABLE(display_status text, credits bigint, amount numeric)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT CASE
           WHEN c.status = 'released' AND g.used_at IS NOT NULL THEN 'used'
           WHEN c.status = 'released' AND g.expires_at IS NOT NULL AND g.expires_at < now() THEN 'expired'
           WHEN c.status = 'released' THEN 'available'
           WHEN c.status = 'releasing' THEN 'pending'
           ELSE c.status
         END AS display_status,
         count(*), coalesce(sum(c.credit_amount), 0)
  FROM public.cashback_credits c
  LEFT JOIN public.generated_coupons g ON g.id = c.coupon_id
  WHERE c.tenant_id = (SELECT public.get_user_tenant_id((SELECT auth.uid())))
  GROUP BY 1;
$$;


--
-- Name: get_catalog_products(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_catalog_products(p_integration_id uuid) RETURNS TABLE(id uuid, name text, price numeric, stock numeric, on_site boolean, sku text, images text[], created_at timestamp without time zone, variants jsonb, brand text)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $_$
  WITH base AS (
    -- cada ->> descomprimia o JSON inteiro de novo (~120 ms por campo nas 7,4 mil linhas da Use Chronic)
    SELECT p.id, p.name, p.sku, p.image_url, p.active, p.loja_integrada_product_id, p.tenant_id,
           COALESCE(r.tipo, 'normal') AS tipo,
           substring(r.pai FROM '(\d+)$')::bigint AS pai_id,
           COALESCE(r.removido, false) AS removed,
           p.active AND NOT COALESCE(r.bloqueado, false) AS on_site,
           COALESCE(NULLIF(p.promotional_price, 0), p.price) AS eff_price,
           GREATEST(COALESCE(r.estoque_quantidade, p.stock, 0), 0) AS qty,
           NULLIF(r.data_criacao, '')::timestamp AS created_at,
           NULLIF(r.marca, '') AS brand_ref,
           r.variacoes, r.imagens, r.imagem_principal
      FROM public.li_products p
      LEFT JOIN LATERAL jsonb_to_record(p.raw_json) AS r(
             tipo text, pai text, removido boolean, bloqueado boolean, estoque_quantidade numeric,
             data_criacao text, marca text, variacoes jsonb, imagens jsonb, imagem_principal jsonb) ON true
     WHERE p.integration_id = p_integration_id
  ),
  kid_rows AS (
    SELECT k.id, k.loja_integrada_product_id AS lid, k.pai_id, k.name, k.qty, k.eff_price, k.created_at, a.attrs, a.cut
      FROM base k
      LEFT JOIN LATERAL (
        SELECT jsonb_object_agg(g.grade_name, g.name) AS attrs,
               -- onde comeca o sufixo " Tamanho:M;Cor:Preto" no nome (da nome ao grupo de variacoes sem pai)
               min(NULLIF(strpos(k.name, ' ' || g.grade_name || ':'), 0)) AS cut
          FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(k.variacoes) = 'array' THEN k.variacoes ELSE '[]'::jsonb END) v
          JOIN public.li_grade_variations g
            ON g.integration_id = p_integration_id
           AND g.variation_id = substring(v FROM '(\d+)$')::bigint
      ) a ON true
     WHERE k.tipo = 'atributo_opcao' AND k.active AND NOT k.removed AND k.qty > 0
  ),
  kids AS (
    SELECT pai_id,
           jsonb_agg(jsonb_build_object('name', name, 'attrs', COALESCE(attrs, '{}'::jsonb), 'stock', qty, 'price', eff_price) ORDER BY name) AS variants,
           sum(qty) AS stock,
           min(eff_price) AS min_price
      FROM kid_rows
     GROUP BY pai_id
  ),
  pics AS (
    -- igual a liImageList do front: principal (original pelo caminho) e as demais na ordem da loja, sem repetir, ate 10
    SELECT b.id,
           (SELECT array_agg(u ORDER BY ord) FROM (
              SELECT DISTINCT ON (u) u, ord FROM (
                SELECT 0 AS ord,
                       CASE WHEN b.imagem_principal->>'caminho' IS NOT NULL
                            THEN 'https://cdn.awsli.com.br/' || (b.imagem_principal->>'caminho')
                            ELSE regexp_replace(COALESCE(b.imagem_principal->>'grande', b.image_url), '^(https?://cdn\.awsli\.com\.br)/\d+x\d+/', '\1/', 'i')
                       END AS u
                UNION ALL
                SELECT 1 + COALESCE((im->>'posicao')::int, 0),
                       CASE WHEN im->>'caminho' IS NOT NULL THEN 'https://cdn.awsli.com.br/' || (im->>'caminho')
                            ELSE regexp_replace(im->>'grande', '^(https?://cdn\.awsli\.com\.br)/\d+x\d+/', '\1/', 'i') END
                  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(b.imagens) = 'array' THEN b.imagens ELSE '[]'::jsonb END) im
              ) x WHERE u IS NOT NULL ORDER BY u, ord
            ) y) AS images
      FROM base b
     WHERE NOT b.removed AND (b.tipo <> 'atributo_opcao' OR (b.active AND b.qty > 0))
  ),
  brands AS (
    SELECT b.brand_ref, mode() WITHIN GROUP (ORDER BY btrim(bp.marca)) AS brand
      FROM base b
      JOIN public.bling_products bp ON bp.codigo = b.sku AND bp.tenant_id = b.tenant_id
     WHERE b.brand_ref IS NOT NULL AND b.sku <> '' AND btrim(COALESCE(bp.marca, '')) <> ''
     GROUP BY b.brand_ref
  ),
  parents AS (
    SELECT b.id, b.name, COALESCE(b.eff_price, k.min_price) AS price,
           CASE WHEN b.tipo = 'atributo' THEN COALESCE(k.stock, 0) ELSE b.qty END AS stock,
           b.on_site, b.sku, pc.images[1:10] AS images, b.created_at,
           COALESCE(k.variants, '[]'::jsonb) AS variants, br.brand
      FROM base b
      LEFT JOIN kids k ON b.tipo = 'atributo' AND k.pai_id = b.loja_integrada_product_id
      LEFT JOIN pics pc ON pc.id = b.id
      LEFT JOIN brands br ON br.brand_ref = b.brand_ref
     WHERE b.tipo <> 'atributo_opcao' AND NOT b.removed
       AND (b.active OR (b.tipo = 'atributo' AND k.stock > 0) OR (b.tipo <> 'atributo' AND b.qty > 0))
  ),
  orphan_kids AS (
    -- pai ausente da tabela (removido conta como presente: as variacoes dele nao voltam como produto solto)
    SELECT k.*, COALESCE(k.pai_id, -k.lid) AS grp,
           btrim(CASE WHEN k.cut > 1 THEN left(k.name, k.cut - 1) ELSE regexp_replace(k.name, '\s+\S+:.*$', '') END) AS base_name
      FROM kid_rows k
     WHERE NOT EXISTS (SELECT 1 FROM base p WHERE p.tipo <> 'atributo_opcao' AND p.loja_integrada_product_id = k.pai_id)
  ),
  orphans AS (
    SELECT g.id, g.name, g.price, g.stock, true AS on_site, NULL::text AS sku, img.images, g.created_at, g.variants,
           NULL::text AS brand
      FROM (
        SELECT o.grp,
               (array_agg(o.id ORDER BY o.lid))[1] AS id,
               (array_agg(o.base_name ORDER BY o.lid))[1] AS name,
               min(o.eff_price) AS price, sum(o.qty) AS stock, min(o.created_at) AS created_at,
               jsonb_agg(jsonb_build_object('name', o.name, 'attrs', COALESCE(o.attrs, '{}'::jsonb), 'stock', o.qty, 'price', o.eff_price) ORDER BY o.name) AS variants
          FROM orphan_kids o
         GROUP BY o.grp
      ) g
      LEFT JOIN LATERAL (
        SELECT pc.images[1:10] AS images
          FROM orphan_kids o JOIN pics pc ON pc.id = o.id
         WHERE o.grp = g.grp AND cardinality(pc.images) > 0
         ORDER BY o.lid LIMIT 1
      ) img ON true
  )
  SELECT * FROM parents
  UNION ALL
  SELECT * FROM orphans;
$_$;


--
-- Name: get_catalog_summary(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_catalog_summary() RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  WITH base AS (
    SELECT lower(split_part(btrim(name), ' ', 1)) AS kind
    FROM public.li_products
    WHERE tenant_id = (SELECT public.get_user_tenant_id((SELECT auth.uid())))
      AND raw_json->>'pai' IS NULL
      AND btrim(coalesce(name, '')) <> ''
  ), grouped AS (
    SELECT kind, count(*) AS total FROM base GROUP BY kind ORDER BY count(*) DESC, kind LIMIT 30
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM base),
    'kinds', coalesce((SELECT jsonb_agg(jsonb_build_object('kind', kind, 'count', total) ORDER BY total DESC, kind) FROM grouped), '[]'::jsonb)
  );
$$;


--
-- Name: get_contact_blockers(uuid, text[], text[], text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_contact_blockers(p_tenant_id uuid, p_emails text[], p_phones text[], p_purpose text) RETURNS TABLE(contact_key text, reason text)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
$$;


--
-- Name: get_coupon_performance(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_coupon_performance(p_tenant_id uuid, p_days integer DEFAULT 90) RETURNS TABLE(origin_type text, issued integer, redeemed integer, revenue numeric, avg_ticket numeric, discount_cost numeric)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT public.caller_has_tenant(p_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT COALESCE(g.origin_type, 'imported'),
         count(*)::int,
         count(g.used_at)::int,
         COALESCE(sum(g.used_order_value) FILTER (WHERE g.used_at IS NOT NULL), 0),
         COALESCE(sum(g.used_order_value) FILTER (WHERE g.used_at IS NOT NULL) / NULLIF(sum(GREATEST(COALESCE(g.li_quantidade_usada, 1), 1)) FILTER (WHERE g.used_at IS NOT NULL), 0), 0),
         COALESCE(sum(COALESCE(g.coupon_value * GREATEST(COALESCE(g.li_quantidade_usada, 1), 1), g.used_order_value * g.discount_percentage / 100)) FILTER (WHERE g.used_at IS NOT NULL), 0)
  FROM public.generated_coupons g
  WHERE g.tenant_id = p_tenant_id AND g.issue_status = 'issued'
    AND (p_days <= 0 OR COALESCE(g.li_data_inicio, g.created_at) >= now() - make_interval(days => p_days))
  GROUP BY 1
  ORDER BY 3 DESC, 2 DESC;
END;
$$;


--
-- Name: get_cron_job_status(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_cron_job_status() RETURNS TABLE(jobid bigint, schedule text, active boolean, jobname text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'cron'
    AS $$
  SELECT jobid, schedule, active, jobname
  FROM cron.job
  WHERE jobname = 'invoke-li-reconciliation-processor-every-3-min'
  LIMIT 1;
$$;


--
-- Name: get_cron_last_run(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_cron_last_run() RETURNS TABLE(runid bigint, job_pid integer, status text, start_time timestamp with time zone, end_time timestamp with time zone, return_message text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'cron'
    AS $$
  SELECT jrd.runid, jrd.job_pid, jrd.status, jrd.start_time, jrd.end_time, jrd.return_message
  FROM cron.job_run_details jrd
  JOIN cron.job j ON j.jobid = jrd.jobid
  WHERE j.jobname = 'invoke-li-reconciliation-processor-every-3-min'
  ORDER BY jrd.start_time DESC
  LIMIT 1;
$$;


--
-- Name: get_customer_communication(uuid, text, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_customer_communication(p_tenant_id uuid, p_email text, p_phone text DEFAULT NULL::text, p_limit integer DEFAULT 30) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_email text := lower(btrim(COALESCE(p_email, '')));
  v_key_email text := CASE WHEN position('@' IN v_email) > 1 THEN v_email END;
  v_key_phone text := public.customer_key(NULL, p_phone);
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 30), 1), 100);
  v_out jsonb;
BEGIN
  IF NOT public.caller_has_tenant(p_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'suppression', (SELECT to_jsonb(x) FROM (
        SELECT s.reason, s.source, s.created_at FROM public.email_suppression_list s
        WHERE s.tenant_id = p_tenant_id AND lower(s.email) = v_key_email ORDER BY s.created_at DESC LIMIT 1) x),
    'phone_blocked', EXISTS (SELECT 1 FROM public.contact_blocks b WHERE b.tenant_id = p_tenant_id AND v_key_phone IS NOT NULL AND regexp_replace(b.phone_e164, '\D', '', 'g') = v_key_phone),
    'newsletter', (SELECT to_jsonb(x) FROM (
        SELECT n.is_baseline, n.first_seen_at, n.removed_at IS NOT NULL AS removed FROM public.li_newsletter_subscribers n
        WHERE n.tenant_id = p_tenant_id AND lower(n.email) = v_key_email ORDER BY n.first_seen_at DESC LIMIT 1) x),
    'touches', COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT t.purpose, t.channel, t.module_ref, t.sent_at FROM public.customer_touches t
        WHERE t.tenant_id = p_tenant_id AND ((v_key_email IS NOT NULL AND t.email = v_key_email) OR (v_key_phone IS NOT NULL AND t.phone = v_key_phone))
        ORDER BY t.sent_at DESC LIMIT v_limit) x), '[]'::jsonb),
    'campaigns', COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT c.internal_name AS campaign_name, c.subject, c.flow_kind, l.status, l.sent_at FROM public.email_campaign_logs l
        JOIN public.email_campaigns c ON c.id = l.campaign_id
        WHERE l.tenant_id = p_tenant_id AND v_key_email IS NOT NULL AND lower(l.recipient_email) = v_key_email AND COALESCE(l.is_test, false) = false
        ORDER BY l.sent_at DESC NULLS LAST LIMIT v_limit) x), '[]'::jsonb),
    'coupons', COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (
        SELECT g.coupon_code, g.origin_type, g.created_at, g.expires_at, g.used_at, g.used_order_value
        FROM public.generated_coupons g
        WHERE g.tenant_id = p_tenant_id AND g.issue_status IS DISTINCT FROM 'pending'
          AND ((v_key_email IS NOT NULL AND lower(g.customer_email) = v_key_email) OR (v_key_phone IS NOT NULL AND public.customer_key(NULL, g.customer_phone) = v_key_phone))
        ORDER BY g.created_at DESC LIMIT v_limit) x), '[]'::jsonb)
  ) INTO v_out;
  RETURN v_out;
END;
$$;


--
-- Name: get_dashboard_health(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_dashboard_health(_tenant_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  d jsonb; v_rpc numeric; v_direct numeric; v_rfm date; v_unknown bigint;
BEGIN
  IF NOT public.caller_has_tenant(_tenant_id) THEN RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501'; END IF;
  d := public.get_dashboard_stats(_tenant_id);
  v_rpc := COALESCE((d->>'total_revenue_this_month')::numeric, 0);
  -- conferência direta (sem passar pelo RPC): LI com status de venda + Bling sem cancelados e sem cópia de pedido da LI
  SELECT COALESCE(SUM((totals_json->>'total')::numeric), 0) INTO v_direct FROM li_orders
    WHERE tenant_id = _tenant_id AND public.li_status_is_sale(status_name) AND created_at_remote >= date_trunc('month', now());
  v_direct := v_direct + COALESCE((SELECT SUM(valor_total) FROM bling_orders
    WHERE tenant_id = _tenant_id AND data_criacao >= date_trunc('month', now())
      AND public.bling_status_is_sale(integration_id, situacao_id)
      AND NOT public.bling_order_is_li_copy(tenant_id, numero_loja)), 0);
  SELECT MAX(reference_date) INTO v_rfm FROM customer_rfm_snapshots
    WHERE integration_id IN (SELECT id FROM integrations WHERE tenant_id = _tenant_id);
  SELECT COUNT(*) INTO v_unknown FROM messages
    WHERE tenant_id = _tenant_id AND created_at >= now() - interval '30 days'
      AND direction NOT IN ('inbound', 'outbound', 'system', 'internal_note');
  RETURN jsonb_build_object(
    'rfm_age_days', CASE WHEN v_rfm IS NULL THEN NULL ELSE (current_date - v_rfm) END,
    'revenue_rpc', v_rpc, 'revenue_direct', v_direct,
    'revenue_mismatch', ABS(v_rpc - v_direct) > 0.01,
    'unknown_message_directions', v_unknown
  );
END;
$$;


--
-- Name: get_dashboard_stats(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_dashboard_stats(_tenant_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  result jsonb;
  _start_this_month timestamptz := date_trunc('month', now());
  _start_last_month timestamptz := date_trunc('month', now() - interval '1 month');
  _end_last_month timestamptz := date_trunc('month', now());
  _30d_ago timestamptz := now() - interval '30 days';
  
  -- Revenue vars
  _li_revenue_this_month numeric := 0;
  _li_orders_this_month bigint := 0;
  _li_revenue_last_month numeric := 0;
  _bling_revenue_this_month numeric := 0;
  _bling_orders_this_month bigint := 0;
  _bling_revenue_last_month numeric := 0;
  _avg_ticket numeric := 0;
  _total_revenue_this_month numeric := 0;
  _total_orders_this_month bigint := 0;
  _revenue_change numeric := 0;
  
  -- Messages
  _msgs_sent bigint := 0;
  _msgs_received bigint := 0;
  
  -- RFM summary
  _rfm_summary jsonb := '[]'::jsonb;
  
  -- Sales by day
  _sales_by_day jsonb := '[]'::jsonb;
  
  -- Delivered counts
  _me_delivered_this_month bigint := 0;
  _me_delivered_30d bigint := 0;
  
  -- Effective LI statuses array
  _effective_statuses text[] := ARRAY['Pedido Entregue', 'Pedido Enviado', 'Pedido Pago'];
BEGIN
  IF NOT public.caller_has_tenant(_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- LI Revenue this month (effective statuses including Pedido Pago)
  SELECT COALESCE(SUM((totals_json->>'total')::numeric), 0), COUNT(*)
  INTO _li_revenue_this_month, _li_orders_this_month
  FROM li_orders
  WHERE tenant_id = _tenant_id
    AND public.li_status_is_sale(status_name)
    AND created_at_remote >= _start_this_month;

  -- LI Revenue last month
  SELECT COALESCE(SUM((totals_json->>'total')::numeric), 0)
  INTO _li_revenue_last_month
  FROM li_orders
  WHERE tenant_id = _tenant_id
    AND public.li_status_is_sale(status_name)
    AND created_at_remote >= _start_last_month
    AND created_at_remote < _end_last_month;

  -- Bling Revenue this month
  SELECT COALESCE(SUM(valor_total), 0), COUNT(*)
  INTO _bling_revenue_this_month, _bling_orders_this_month
  FROM bling_orders
  WHERE tenant_id = _tenant_id
    AND data_criacao >= _start_this_month
    AND public.bling_status_is_sale(integration_id, situacao_id)
    AND NOT public.bling_order_is_li_copy(tenant_id, numero_loja);

  -- Bling Revenue last month
  SELECT COALESCE(SUM(valor_total), 0)
  INTO _bling_revenue_last_month
  FROM bling_orders
  WHERE tenant_id = _tenant_id
    AND data_criacao >= _start_last_month
    AND data_criacao < _end_last_month
    AND public.bling_status_is_sale(integration_id, situacao_id)
    AND NOT public.bling_order_is_li_copy(tenant_id, numero_loja);

  _total_revenue_this_month := _li_revenue_this_month + _bling_revenue_this_month;
  _total_orders_this_month := _li_orders_this_month + _bling_orders_this_month;
  
  IF _total_orders_this_month > 0 THEN
    _avg_ticket := _total_revenue_this_month / _total_orders_this_month;
  END IF;

  DECLARE
    _total_last numeric := _li_revenue_last_month + _bling_revenue_last_month;
  BEGIN
    IF _total_last > 0 THEN
      _revenue_change := ROUND(((_total_revenue_this_month - _total_last) / _total_last) * 100);
    END IF;
  END;

  -- Messages last 30 days
  SELECT 
    COUNT(*) FILTER (WHERE direction = 'outbound'),
    COUNT(*) FILTER (WHERE direction = 'inbound')
  INTO _msgs_sent, _msgs_received
  FROM messages
  WHERE tenant_id = _tenant_id
    AND created_at >= _30d_ago;

  -- RFM Summary (latest snapshot)
  SELECT COALESCE(jsonb_agg(row_to_json(r)), '[]'::jsonb)
  INTO _rfm_summary
  FROM (
    SELECT segment_name, COUNT(*) as count
    FROM customer_rfm_snapshots
    WHERE integration_id IN (SELECT id FROM integrations WHERE tenant_id = _tenant_id)
      AND reference_date = (
        SELECT MAX(reference_date) FROM customer_rfm_snapshots 
        WHERE integration_id IN (SELECT id FROM integrations WHERE tenant_id = _tenant_id)
      )
    GROUP BY segment_name
    ORDER BY count DESC
  ) r;

  -- Sales by day (last 30 days) - combined LI + Bling
  SELECT COALESCE(jsonb_agg(row_to_json(r) ORDER BY r.date), '[]'::jsonb)
  INTO _sales_by_day
  FROM (
    SELECT d::date as date, 
      COALESCE(li.revenue, 0) + COALESCE(bl.revenue, 0) as total,
      COALESCE(li.cnt, 0) + COALESCE(bl.cnt, 0) as count
    FROM generate_series(_30d_ago::date, now()::date, '1 day') d
    LEFT JOIN (
      SELECT created_at_remote::date as day, 
        SUM((totals_json->>'total')::numeric) as revenue,
        COUNT(*) as cnt
      FROM li_orders
      WHERE tenant_id = _tenant_id
        AND public.li_status_is_sale(status_name)
        AND created_at_remote >= _30d_ago
      GROUP BY day
    ) li ON li.day = d::date
    LEFT JOIN (
      SELECT data_criacao::date as day,
        SUM(valor_total) as revenue,
        COUNT(*) as cnt
      FROM bling_orders
      WHERE tenant_id = _tenant_id
        AND data_criacao >= _30d_ago
        AND public.bling_status_is_sale(integration_id, situacao_id)
    AND NOT public.bling_order_is_li_copy(tenant_id, numero_loja)
      GROUP BY day
    ) bl ON bl.day = d::date
  ) r;

  -- ME delivered counts
  SELECT COUNT(*) INTO _me_delivered_this_month
  FROM me_shipments
  WHERE tenant_id = _tenant_id AND status = 'delivered' AND delivered_at >= _start_this_month;
  
  SELECT COUNT(*) INTO _me_delivered_30d
  FROM me_shipments
  WHERE tenant_id = _tenant_id AND status = 'delivered' AND delivered_at >= _30d_ago;

  -- Top products (this month, with 30d fallback)
  DECLARE
    _top_products jsonb := '[]'::jsonb;
    _top_products_30d jsonb := '[]'::jsonb;
  BEGIN
    -- This month
    SELECT COALESCE(jsonb_agg(row_to_json(r)), '[]'::jsonb)
    INTO _top_products
    FROM (
      SELECT name, SUM(quantity) as quantity, SUM(revenue) as revenue
      FROM (
        SELECT boi.produto_nome as name, COALESCE(boi.quantidade, 0) as quantity, COALESCE(boi.valor_total, 0) as revenue
        FROM bling_order_items boi
        JOIN bling_orders bo ON bo.id = boi.order_id
        WHERE boi.tenant_id = _tenant_id
          AND bo.data_criacao >= _start_this_month
          AND public.bling_status_is_sale(bo.integration_id, bo.situacao_id)
          AND NOT public.bling_order_is_li_copy(bo.tenant_id, bo.numero_loja)
        UNION ALL
        SELECT oi.name, COALESCE(oi.qty, 0), COALESCE(oi.price, 0) * COALESCE(oi.qty, 0)
        FROM li_order_items oi
        JOIN li_orders o ON o.id = oi.order_id
        WHERE oi.tenant_id = _tenant_id
          AND public.li_status_is_sale(o.status_name)
          AND o.created_at_remote >= _start_this_month
      ) combined
      WHERE name IS NOT NULL
      GROUP BY name
      ORDER BY revenue DESC
      LIMIT 5
    ) r;

    -- Last 30 days (fallback)
    SELECT COALESCE(jsonb_agg(row_to_json(r)), '[]'::jsonb)
    INTO _top_products_30d
    FROM (
      SELECT name, SUM(quantity) as quantity, SUM(revenue) as revenue
      FROM (
        SELECT boi.produto_nome as name, COALESCE(boi.quantidade, 0) as quantity, COALESCE(boi.valor_total, 0) as revenue
        FROM bling_order_items boi
        JOIN bling_orders bo ON bo.id = boi.order_id
        WHERE boi.tenant_id = _tenant_id
          AND bo.data_criacao >= _30d_ago
          AND public.bling_status_is_sale(bo.integration_id, bo.situacao_id)
          AND NOT public.bling_order_is_li_copy(bo.tenant_id, bo.numero_loja)
        UNION ALL
        SELECT oi.name, COALESCE(oi.qty, 0), COALESCE(oi.price, 0) * COALESCE(oi.qty, 0)
        FROM li_order_items oi
        JOIN li_orders o ON o.id = oi.order_id
        WHERE oi.tenant_id = _tenant_id
          AND public.li_status_is_sale(o.status_name)
          AND o.created_at_remote >= _30d_ago
      ) combined
      WHERE name IS NOT NULL
      GROUP BY name
      ORDER BY revenue DESC
      LIMIT 5
    ) r;

    result := jsonb_build_object(
      'total_revenue_this_month', _total_revenue_this_month,
      'total_orders_this_month', _total_orders_this_month,
      'revenue_change', _revenue_change,
      'avg_ticket', ROUND(_avg_ticket, 2),
      'msgs_sent_30d', _msgs_sent,
      'msgs_received_30d', _msgs_received,
      'rfm_summary', _rfm_summary,
      'sales_by_day', _sales_by_day,
      'top_products', _top_products,
      'top_products_30d', _top_products_30d,
      'me_delivered_this_month', _me_delivered_this_month,
      'me_delivered_30d', _me_delivered_30d
    );
  END;

  RETURN result;
END;
$$;


--
-- Name: get_email_campaign_conversions(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_email_campaign_conversions(p_tenant_id uuid, p_campaign_id uuid) RETURNS TABLE(platform text, order_id uuid, order_number text, customer_email text, order_total numeric, ordered_at timestamp with time zone, attribution_type text, touch_at timestamp with time zone, coupon_code text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT v.platform, v.order_id, v.order_number, v.customer_email, v.order_total,
         v.ordered_at, v.attribution_type, v.touch_at, v.coupon_code
  FROM public.email_campaign_conversions v
  WHERE public.caller_has_tenant(p_tenant_id)
    AND v.tenant_id = p_tenant_id AND v.campaign_id = p_campaign_id
  ORDER BY v.ordered_at DESC
  LIMIT 200;
$$;


--
-- Name: get_email_campaign_performance(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_email_campaign_performance(p_tenant_id uuid, p_campaign_id uuid DEFAULT NULL::uuid) RETURNS TABLE(campaign_id uuid, internal_name text, subject text, status text, sent_at timestamp with time zone, total_sent integer, total_delivered integer, unique_opens integer, unique_clicks integer, orders bigint, revenue numeric, orders_coupon bigint, revenue_coupon numeric, orders_click bigint, revenue_click numeric, orders_open bigint, revenue_open numeric, window_days integer, coupon_codes text[], refreshed_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT c.id, c.internal_name, c.subject, c.status::text,
         COALESCE(c.sent_at, c.started_at, c.created_at),
         COALESCE(c.total_sent, 0), COALESCE(c.total_delivered, 0), c.unique_opens, c.unique_clicks,
         count(v.id), COALESCE(sum(v.order_total), 0),
         count(v.id) FILTER (WHERE v.attribution_type = 'coupon'),
         COALESCE(sum(v.order_total) FILTER (WHERE v.attribution_type = 'coupon'), 0),
         count(v.id) FILTER (WHERE v.attribution_type = 'click'),
         COALESCE(sum(v.order_total) FILTER (WHERE v.attribution_type = 'click'), 0),
         count(v.id) FILTER (WHERE v.attribution_type = 'open'),
         COALESCE(sum(v.order_total) FILTER (WHERE v.attribution_type = 'open'), 0),
         c.attribution_window_days, c.coupon_codes, c.attribution_refreshed_at
  FROM public.email_campaigns c
  LEFT JOIN public.email_campaign_conversions v ON v.campaign_id = c.id
  WHERE public.caller_has_tenant(p_tenant_id)
    AND c.tenant_id = p_tenant_id
    AND (p_campaign_id IS NULL OR c.id = p_campaign_id)
    AND (p_campaign_id IS NOT NULL OR c.status::text IN ('sent', 'sending'))
  GROUP BY c.id
  ORDER BY COALESCE(c.sent_at, c.started_at, c.created_at) DESC
  LIMIT 100;
$$;


--
-- Name: get_email_campaign_progress(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_email_campaign_progress(p_tenant_id uuid, p_campaign_id uuid) RETURNS TABLE(pending bigint, sending bigint, sent bigint, failed bigint, total bigint)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT count(*) FILTER (WHERE q.status = 'pending'),
         count(*) FILTER (WHERE q.status = 'sending'),
         count(*) FILTER (WHERE q.status = 'sent'),
         count(*) FILTER (WHERE q.status = 'failed'),
         count(*)
  FROM public.email_send_queue q
  WHERE public.caller_has_tenant(p_tenant_id) AND q.tenant_id = p_tenant_id AND q.campaign_id = p_campaign_id;
$$;


--
-- Name: get_email_campaign_recipients(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_email_campaign_recipients(p_tenant_id uuid, p_campaign_id uuid, p_segment text DEFAULT 'all'::text) RETURNS TABLE(email text, name text, sent_at timestamp with time zone, opens bigint, first_open_at timestamp with time zone, last_open_at timestamp with time zone, clicks bigint, last_click_at timestamp with time zone, orders bigint, revenue numeric, unsubscribed boolean, bounced boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH base AS (
    SELECT lower(btrim(l.recipient_email)) AS em,
           max(l.recipient_name) AS nm,
           min(l.sent_at) AS sent,
           bool_or(l.status IN ('failed', 'error', 'bounced')) AS failed
    FROM public.email_campaign_logs l
    WHERE public.caller_has_tenant(p_tenant_id)
      AND l.tenant_id = p_tenant_id AND l.campaign_id = p_campaign_id
      AND COALESCE(l.is_test, false) = false
      AND l.recipient_email IS NOT NULL AND btrim(l.recipient_email) <> ''
    GROUP BY 1
  ),
  ev AS (
    SELECT lower(btrim(e.recipient_email)) AS em,
           count(*) FILTER (WHERE e.event_type = 'open') AS opens,
           min(e.created_at) FILTER (WHERE e.event_type = 'open') AS first_open,
           max(e.created_at) FILTER (WHERE e.event_type = 'open') AS last_open,
           count(*) FILTER (WHERE e.event_type = 'click') AS clicks,
           max(e.created_at) FILTER (WHERE e.event_type = 'click') AS last_click,
           bool_or(e.event_type = 'unsubscribe') AS unsub,
           bool_or(e.event_type IN ('bounce', 'complaint')) AS bnc
    FROM public.email_events e
    WHERE e.tenant_id = p_tenant_id AND e.campaign_id = p_campaign_id
    GROUP BY 1
  ),
  conv AS (
    SELECT lower(btrim(v.customer_email)) AS em, count(*) AS orders, sum(v.order_total) AS revenue
    FROM public.email_campaign_conversions v
    WHERE v.tenant_id = p_tenant_id AND v.campaign_id = p_campaign_id
    GROUP BY 1
  ),
  joined AS (
    SELECT b.em, b.nm, b.sent,
           COALESCE(ev.opens, 0) AS opens, ev.first_open, ev.last_open,
           COALESCE(ev.clicks, 0) AS clicks, ev.last_click,
           COALESCE(conv.orders, 0) AS orders, COALESCE(conv.revenue, 0) AS revenue,
           COALESCE(ev.unsub, false) AS unsub,
           (COALESCE(ev.bnc, false) OR b.failed) AS bounced
    FROM base b
    LEFT JOIN ev ON ev.em = b.em
    LEFT JOIN conv ON conv.em = b.em
  )
  SELECT j.em, j.nm, j.sent, j.opens, j.first_open, j.last_open, j.clicks, j.last_click,
         j.orders, j.revenue, j.unsub, j.bounced
  FROM joined j
  WHERE CASE p_segment
          WHEN 'all'                THEN NOT j.bounced
          WHEN 'opened'             THEN j.opens > 0
          WHEN 'clicked'            THEN j.clicks > 0
          WHEN 'purchased'          THEN j.orders > 0
          WHEN 'not_opened'         THEN j.opens = 0 AND NOT j.bounced
          WHEN 'opened_not_clicked' THEN j.opens > 0 AND j.clicks = 0
          WHEN 'unsubscribed'       THEN j.unsub
          WHEN 'bounced'            THEN j.bounced
          ELSE false
        END
  ORDER BY j.em;
$$;


--
-- Name: get_email_campaign_top_links(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_email_campaign_top_links(p_tenant_id uuid, p_campaign_id uuid) RETURNS TABLE(link_url text, clicks bigint, unique_clickers bigint)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT e.link_url, count(*), count(DISTINCT lower(btrim(e.recipient_email)))
  FROM public.email_events e
  WHERE public.caller_has_tenant(p_tenant_id)
    AND e.tenant_id = p_tenant_id AND e.campaign_id = p_campaign_id
    AND e.event_type = 'click' AND e.link_url IS NOT NULL
  GROUP BY e.link_url
  ORDER BY 3 DESC, 2 DESC
  LIMIT 20;
$$;


--
-- Name: get_email_health(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_email_health(p_tenant_id uuid, p_days integer DEFAULT 30) RETURNS TABLE(sent bigint, failed bigint, unsubscribed bigint, bounced bigint, complaints bigint, campaigns bigint, stuck_campaigns bigint, last_send_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH c AS (
    SELECT id, status, send_lease_until, started_at, sent_at FROM public.email_campaigns
    WHERE public.caller_has_tenant(p_tenant_id) AND tenant_id = p_tenant_id
      AND COALESCE(sent_at, started_at, created_at) >= now() - make_interval(days => GREATEST(p_days, 1))
      AND status IN ('sent', 'sending', 'paused', 'error')
  ),
  q AS (
    SELECT count(*) FILTER (WHERE s.status = 'sent') AS sent, count(*) FILTER (WHERE s.status = 'failed') AS failed
    FROM public.email_send_queue s WHERE s.campaign_id IN (SELECT id FROM c)
  ),
  ev AS (
    SELECT count(DISTINCT lower(e.recipient_email)) FILTER (WHERE e.event_type = 'unsubscribe') AS unsub,
           count(DISTINCT lower(e.recipient_email)) FILTER (WHERE e.event_type = 'bounce') AS bnc,
           count(DISTINCT lower(e.recipient_email)) FILTER (WHERE e.event_type = 'complaint') AS cmp
    FROM public.email_events e WHERE e.campaign_id IN (SELECT id FROM c)
  )
  SELECT q.sent, q.failed, ev.unsub, ev.bnc, ev.cmp,
         (SELECT count(*) FROM c),
         (SELECT count(*) FROM c WHERE status = 'sending' AND (send_lease_until IS NULL OR send_lease_until < now() - interval '10 minutes')
            AND started_at < now() - interval '30 minutes'),
         (SELECT max(COALESCE(sent_at, started_at)) FROM c)
  FROM q, ev;
$$;


--
-- Name: get_internal_headers(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_internal_headers() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object(
    'Content-Type', 'application/json',
    'x-cron-secret', COALESCE(
      (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET' LIMIT 1),
      'missing-cron-secret'
    )
  );
$$;


--
-- Name: get_li_parent_products(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_li_parent_products() RETURNS TABLE(id uuid, name text, sku text, price numeric, promotional_price numeric, image_url text, image_path text, image_large text, url text, variant_count bigint)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT p.id, p.name, p.sku, p.price, p.promotional_price, p.image_url,
         p.raw_json->'imagem_principal'->>'caminho',
         p.raw_json->'imagem_principal'->>'grande',
         p.raw_json->>'url',
         count(c.id)
  FROM public.li_products p
  LEFT JOIN public.li_products c
    ON c.tenant_id = p.tenant_id
   AND c.raw_json->>'tipo' = 'atributo_opcao'
   AND c.active
   AND c.raw_json->>'pai' = '/api/v1/produto/' || p.loja_integrada_product_id
  WHERE p.raw_json->>'tipo' IN ('atributo', 'normal')
    AND COALESCE((p.raw_json->>'removido')::boolean, false) = false
    AND COALESCE((p.raw_json->>'ativo')::boolean, p.active, false)
  GROUP BY p.id
  HAVING count(c.id) > 0 OR p.raw_json->>'tipo' = 'normal'
  ORDER BY p.name;
$$;


--
-- Name: get_li_showcase_products(text, integer, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_li_showcase_products(p_mode text DEFAULT 'bestsellers'::text, p_limit integer DEFAULT 6, p_days integer DEFAULT 90) RETURNS TABLE(id uuid, name text, sku text, price numeric, promotional_price numeric, image_url text, image_path text, image_large text, url text, score numeric)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $_$
  WITH parents AS (
    SELECT * FROM public.get_li_parent_products()
  ),
  sold AS (
    SELECT COALESCE(substring(v.raw_json->>'pai' from '[0-9]+$'), (it->>'product_id')) AS parent_lid,
           sum(COALESCE((it->>'qty')::numeric, 1)) AS qty
    FROM public.li_orders o
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(o.items_json, '[]'::jsonb)) AS it
    LEFT JOIN public.li_products v
      ON v.tenant_id = o.tenant_id AND v.loja_integrada_product_id::text = (it->>'product_id')
    WHERE p_mode = 'bestsellers'
      AND o.created_at_remote >= now() - make_interval(days => GREATEST(p_days, 1))
      AND COALESCE(o.status_id, 0) NOT IN (7, 8, 16, 1020)
    GROUP BY 1
  )
  SELECT p.id, p.name, p.sku, p.price, p.promotional_price, p.image_url, p.image_path, p.image_large, p.url,
         CASE p_mode
           WHEN 'bestsellers' THEN COALESCE(s.qty, 0)
           WHEN 'newest'      THEN extract(epoch FROM (lp.raw_json->>'data_criacao')::timestamptz)
           ELSE COALESCE(p.price - p.promotional_price, 0)
         END AS score
  FROM parents p
  JOIN public.li_products lp ON lp.id = p.id
  LEFT JOIN sold s ON s.parent_lid = lp.loja_integrada_product_id::text
  WHERE (p.image_path IS NOT NULL OR p.image_large IS NOT NULL OR p.image_url IS NOT NULL)
    AND CASE p_mode
          WHEN 'bestsellers' THEN COALESCE(s.qty, 0) > 0
          WHEN 'newest'      THEN true
          WHEN 'promo'       THEN p.promotional_price IS NOT NULL AND p.promotional_price > 0 AND p.promotional_price < p.price
          ELSE false
        END
  ORDER BY score DESC NULLS LAST, p.name
  LIMIT LEAST(GREATEST(p_limit, 1), 24);
$_$;


--
-- Name: get_me_cron_job_status(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_me_cron_job_status() RETURNS TABLE(jobid bigint, schedule text, active boolean, jobname text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'cron'
    AS $$
  SELECT jobid, schedule, active, jobname
  FROM cron.job
  WHERE jobname = 'melhor-envio-sync-hourly'
  LIMIT 1;
$$;


--
-- Name: get_me_cron_last_run(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_me_cron_last_run() RETURNS TABLE(runid bigint, job_pid integer, status text, start_time timestamp with time zone, end_time timestamp with time zone, return_message text)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'cron'
    AS $$
  SELECT jrd.runid, jrd.job_pid, jrd.status, jrd.start_time, jrd.end_time, jrd.return_message
  FROM cron.job_run_details jrd
  JOIN cron.job j ON j.jobid = jrd.jobid
  WHERE j.jobname = 'melhor-envio-sync-hourly'
  ORDER BY jrd.start_time DESC
  LIMIT 1;
$$;


--
-- Name: get_message_performance(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_message_performance(p_tenant_id uuid, p_days integer DEFAULT 30) RETURNS TABLE(purpose text, touches integer, people integer, email_touches integer, whatsapp_touches integer, coupons_issued integer, coupons_redeemed integer, revenue numeric)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT public.caller_has_tenant(p_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  WITH t AS (
    SELECT x.purpose, count(*)::int AS touches, count(DISTINCT COALESCE(x.email, x.phone))::int AS people,
           count(*) FILTER (WHERE x.channel = 'email')::int AS email_touches, count(*) FILTER (WHERE x.channel = 'whatsapp')::int AS whatsapp_touches
    FROM public.customer_touches x
    WHERE x.tenant_id = p_tenant_id AND x.sent_at >= now() - make_interval(days => p_days)
    GROUP BY x.purpose
  ), c AS (
    -- origem do cupom -> finalidade do envio que o entrega
    SELECT CASE g.origin_type WHEN 'email_campaign' THEN 'campaign' ELSE g.origin_type END AS purpose,
           count(*)::int AS issued, count(g.used_at)::int AS redeemed, COALESCE(sum(g.used_order_value) FILTER (WHERE g.used_at IS NOT NULL), 0) AS revenue
    FROM public.generated_coupons g
    WHERE g.tenant_id = p_tenant_id AND g.issue_status IS DISTINCT FROM 'pending' AND g.created_at >= now() - make_interval(days => p_days)
      AND g.origin_type IN ('email_campaign', 'recovery', 'welcome', 'cashback', 'birthday', 'reactivation')
    GROUP BY 1
  )
  SELECT COALESCE(t.purpose, c.purpose), COALESCE(t.touches, 0), COALESCE(t.people, 0), COALESCE(t.email_touches, 0), COALESCE(t.whatsapp_touches, 0),
         COALESCE(c.issued, 0), COALESCE(c.redeemed, 0), COALESCE(c.revenue, 0)
  FROM t FULL JOIN c ON c.purpose = t.purpose
  ORDER BY 2 DESC, 1;
END;
$$;


--
-- Name: get_missing_li_grade_variations(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_missing_li_grade_variations(p_integration_id uuid) RETURNS TABLE(grade_id bigint, variation_id bigint)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $_$
  SELECT DISTINCT substring(v FROM 'grade/(\d+)/')::bigint, substring(v FROM '(\d+)$')::bigint
    FROM public.li_products p, jsonb_array_elements_text(COALESCE(p.raw_json->'variacoes', '[]'::jsonb)) v
   WHERE p.integration_id = p_integration_id
     AND (p.active OR COALESCE((p.raw_json->>'estoque_quantidade')::numeric, 0) > 0)
     AND v ~ 'grade/\d+/variacao/\d+$'
     AND NOT EXISTS (SELECT 1 FROM public.li_grade_variations g
                      WHERE g.integration_id = p_integration_id AND g.variation_id = substring(v FROM '(\d+)$')::bigint);
$_$;


--
-- Name: get_profit_report(uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_profit_report(_tenant_id uuid, _month date DEFAULT NULL::date) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    SET "TimeZone" TO 'America/Sao_Paulo'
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


--
-- Name: get_push_status(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_push_status(_endpoint text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: get_push_targets(bigint); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_push_targets(_outbox_id bigint) RETURNS TABLE(subscription_id uuid, user_id uuid, endpoint text, p256dh text, auth text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: get_push_test_result(bigint); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_push_test_result(_id bigint) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT jsonb_build_object('sent', o.sent_at IS NOT NULL, 'result', o.result)
    FROM public.push_outbox o
   WHERE o.id = _id AND o.kind = 'test' AND o.target_user_id = auth.uid()
$$;


--
-- Name: get_reactivation_results(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_reactivation_results(p_config_id uuid) RETURNS TABLE(sent bigint, unreachable bigint, failed bigint, returned bigint, revenue numeric)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  WITH s AS (
    SELECT id, tenant_id, created_at, lower(coalesce(customer_email, '')) AS em, customer_key
    FROM public.reactivation_executions WHERE config_id = p_config_id AND status = 'sent'
  ),
  m AS (
    SELECT o.id AS order_id, s.id AS exec_id, coalesce((o.totals_json->>'total')::numeric, 0) AS total
    FROM s JOIN public.li_orders o
      ON o.tenant_id = s.tenant_id
     AND o.created_at_remote > s.created_at AND o.created_at_remote < s.created_at + interval '30 days'
     AND coalesce(o.status_name, '') !~* 'cancel|devolv'
     AND ((s.em <> '' AND lower(coalesce(o.raw_json->'cliente'->>'email', '')) = s.em)
       OR (s.customer_key IS NOT NULL AND length(s.customer_key) >= 10
           AND right(regexp_replace(coalesce(o.raw_json->'cliente'->>'telefone_celular', ''), '\D', '', 'g'), 10) = right(s.customer_key, 10)))
  )
  SELECT
    (SELECT count(*) FROM public.reactivation_executions WHERE config_id = p_config_id AND status = 'sent'),
    (SELECT count(*) FROM public.reactivation_executions WHERE config_id = p_config_id AND status = 'unreachable'),
    (SELECT count(*) FROM public.reactivation_executions WHERE config_id = p_config_id AND status = 'failed'),
    (SELECT count(DISTINCT exec_id) FROM m),
    (SELECT coalesce(sum(total), 0) FROM (SELECT DISTINCT ON (order_id) order_id, total FROM m) d);
$$;


--
-- Name: get_recent_email_recipients(uuid, text[], integer, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_recent_email_recipients(p_tenant_id uuid, p_emails text[], p_days integer, p_exclude_campaign uuid DEFAULT NULL::uuid) RETURNS TABLE(email text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT DISTINCT lower(btrim(l.recipient_email))
  FROM public.email_campaign_logs l
  WHERE l.tenant_id = p_tenant_id
    AND COALESCE(l.is_test, false) = false
    AND l.status IN ('delivered', 'sent')
    AND l.sent_at >= now() - make_interval(days => GREATEST(p_days, 1))
    AND (p_exclude_campaign IS NULL OR l.campaign_id IS DISTINCT FROM p_exclude_campaign)
    AND lower(btrim(l.recipient_email)) = ANY (p_emails);
$$;


--
-- Name: get_revenue_attribution(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_revenue_attribution(p_tenant_id uuid, p_lookback_days integer DEFAULT 90) RETURNS TABLE(campaign_id uuid, campaign_name text, sent_count bigint, opens bigint, clicks bigint, attributed_customers bigint, attributed_revenue numeric)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public', 'pg_catalog'
    AS $$
  WITH engaged AS (
    SELECT DISTINCT
      ee.campaign_id,
      ee.recipient_email,
      MAX(CASE WHEN ee.event_type = 'open'  THEN 1 ELSE 0 END) AS had_open,
      MAX(CASE WHEN ee.event_type = 'click' THEN 1 ELSE 0 END) AS had_click
    FROM public.email_events ee
    WHERE ee.tenant_id = p_tenant_id
      AND ee.event_type IN ('open', 'click')
      AND ee.created_at >= NOW() - (p_lookback_days || ' days')::INTERVAL
    GROUP BY ee.campaign_id, ee.recipient_email
  ),
  per_campaign AS (
    SELECT
      e.campaign_id,
      SUM(e.had_open)                            AS opens,
      SUM(e.had_click)                           AS clicks,
      COUNT(DISTINCT e.recipient_email)          AS unique_engaged,
      COALESCE(SUM(s.revenue_total), 0)          AS attributed_revenue
    FROM engaged e
    LEFT JOIN public.customer_rfm_snapshots s
      ON s.tenant_id = p_tenant_id
      AND LOWER(s.customer_email) = LOWER(e.recipient_email)
    GROUP BY e.campaign_id
  )
  SELECT
    ec.id                                AS campaign_id,
    ec.internal_name                     AS campaign_name,
    COALESCE(ec.total_sent, 0)::BIGINT    AS sent_count,
    COALESCE(pc.opens, 0)::BIGINT        AS opens,
    COALESCE(pc.clicks, 0)::BIGINT       AS clicks,
    COALESCE(pc.unique_engaged, 0)       AS attributed_customers,
    COALESCE(pc.attributed_revenue, 0)   AS attributed_revenue
  FROM public.email_campaigns ec
  LEFT JOIN per_campaign pc ON pc.campaign_id = ec.id
  WHERE public.caller_has_tenant(p_tenant_id)
    AND ec.tenant_id = p_tenant_id
    AND ec.status = 'sent'
  ORDER BY COALESCE(pc.attributed_revenue, 0) DESC
  LIMIT 25;
$$;


--
-- Name: get_rfm_audience_li_customers(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_rfm_audience_li_customers(p_tenant_id uuid, p_audience_id uuid) RETURNS TABLE(li_customer_id bigint, email text, current_group text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
  WITH snaps AS (
    SELECT s.customer_id,
           CASE WHEN s.customer_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN s.customer_id::uuid END AS li_uuid,
           CASE WHEN s.customer_id ~ '^li_[0-9]+$' THEN substring(s.customer_id FROM 4)::integer END AS li_n,
           public.customer_key(s.customer_email, s.customer_phone) AS k
    FROM public.rfm_audience_members am
    JOIN public.customer_rfm_snapshots s ON s.id = am.snapshot_id
    WHERE am.audience_id = p_audience_id AND am.tenant_id = p_tenant_id AND s.source_type = 'loja_integrada' AND public.caller_has_tenant(p_tenant_id)
  ), matched AS (
    SELECT c.id FROM snaps JOIN public.li_customers c ON c.id = snaps.li_uuid AND c.tenant_id = p_tenant_id
    UNION
    SELECT c.id FROM snaps JOIN public.li_customers c ON c.loja_integrada_customer_id = snaps.li_n AND c.tenant_id = p_tenant_id
    UNION
    SELECT c.id FROM snaps JOIN public.li_customers c ON c.tenant_id = p_tenant_id AND public.customer_key(c.email, c.phone) = snaps.k
  )
  SELECT DISTINCT ON (c.loja_integrada_customer_id) c.loja_integrada_customer_id::bigint, lower(btrim(c.email)), c.raw_json->'grupo'->>'nome'
  FROM matched m JOIN public.li_customers c ON c.id = m.id
$_$;


--
-- Name: get_rfm_history(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_rfm_history(p_integration_id uuid) RETURNS TABLE(reference_date date, segment_name text, total bigint)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT h.reference_date, h.segment_name, h.customers::bigint
  FROM public.rfm_history_daily h
  WHERE h.integration_id = p_integration_id
  ORDER BY h.reference_date;
$$;


--
-- Name: get_rfm_migration(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_rfm_migration(p_integration_id uuid, p_days integer DEFAULT 30) RETURNS TABLE(from_segment text, to_segment text, customers bigint, revenue numeric)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT c.from_segment, c.to_segment, count(*)::bigint, COALESCE(sum(c.revenue_total), 0)
  FROM public.rfm_segment_changes c
  WHERE c.integration_id = p_integration_id
    AND c.changed_on >= (now() AT TIME ZONE 'America/Sao_Paulo')::date - p_days
  GROUP BY c.from_segment, c.to_segment
  ORDER BY count(*) DESC;
$$;


--
-- Name: get_rfm_overview(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_rfm_overview(p_integration_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    SET "TimeZone" TO 'America/Sao_Paulo'
    AS $$
DECLARE
  v_tenant uuid;
  v_set public.rfm_settings%ROWTYPE;
  v_has_set boolean;
  v_eff jsonb;
  v_ref date;
  v_window int;
  v_wstart date;
  v_settings jsonb;
  v_result jsonb;
  v_admin boolean;
  v_fees boolean;
  v_tax boolean;
BEGIN
  SELECT i.tenant_id INTO v_tenant FROM public.integrations i WHERE i.id = p_integration_id;
  IF v_tenant IS NULL OR NOT public.caller_has_tenant(v_tenant) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- lucro só para dono/admin (mesma regra da aba Lucro real); para os outros os campos de lucro vêm null
  v_admin := public.caller_is_trusted() OR public.is_tenant_admin(auth.uid(), v_tenant);
  IF v_admin THEN
    v_fees := EXISTS (SELECT 1 FROM public.profit_payment_fees pf WHERE pf.tenant_id = v_tenant)
           OR EXISTS (SELECT 1 FROM public.bling_formas_pagamento bf
                      WHERE bf.integration_id = p_integration_id AND (coalesce(bf.taxa_aliquota, 0) > 0 OR coalesce(bf.taxa_valor, 0) > 0));
    v_tax := coalesce((SELECT ps.tax_percent > 0 FROM public.profit_settings ps WHERE ps.tenant_id = v_tenant), false);
  END IF;

  SELECT * INTO v_set FROM public.rfm_settings rs WHERE rs.integration_id = p_integration_id;
  v_has_set := FOUND;
  v_eff := CASE WHEN v_has_set THEN v_set.effective END;
  v_window := coalesce(CASE WHEN v_has_set THEN v_set.window_months END, 24);

  SELECT max(s.reference_date) INTO v_ref FROM public.customer_rfm_snapshots s WHERE s.integration_id = p_integration_id;

  -- janela usada no último cálculo (gravada pelo rfm-calculator); sem ela, a da régua salva
  v_wstart := coalesce(
    nullif(v_eff->>'window_start', '')::date,
    (coalesce(v_ref, current_date) - make_interval(months => coalesce((v_eff->>'window_months')::int, v_window)))::date
  );

  v_settings := jsonb_build_object(
    'window_months',    v_window,
    'recency_mode',     coalesce(CASE WHEN v_has_set THEN v_set.recency_mode END, 'auto'),
    'recency_custom',   CASE WHEN v_has_set THEN to_jsonb(v_set.recency_custom) END,
    'frequency_custom', CASE WHEN v_has_set THEN to_jsonb(v_set.frequency_custom) END,
    'monetary_mode',    coalesce(CASE WHEN v_has_set THEN v_set.monetary_mode END, 'auto'),
    'monetary_custom',  CASE WHEN v_has_set THEN to_jsonb(v_set.monetary_custom) END
  );

  WITH cat(name, grp, rank) AS (
    VALUES ('Campeões', 'proteger', 1), ('Fiéis', 'proteger', 2), ('Potenciais Fiéis', 'desenvolver', 3),
           ('Promissores', 'desenvolver', 4), ('Novos Clientes', 'desenvolver', 5), ('Precisam Atenção', 'recuperar', 6),
           ('Não Perder', 'recuperar', 7), ('Em Risco', 'recuperar', 8), ('Prestes a Dormir', 'reativar', 9),
           ('Hibernando', 'reativar', 10), ('Perdidos', 'reativar', 11)
  ), grps(key, ord) AS (
    VALUES ('proteger', 1), ('recuperar', 2), ('desenvolver', 3), ('reativar', 4)
  ), s AS MATERIALIZED (
    SELECT x.customer_id, x.segment_name, x.r_score, x.f_score, x.recency_days, x.in_window,
           coalesce(x.orders_in_window, x.orders_count, 0) AS orders_w,
           coalesce(x.revenue_in_window, x.revenue_total, 0) AS revenue_w,
           x.coupon_orders_in_window AS coupon_w,
           coalesce(x.revenue_total, 0) AS revenue_all,
           CASE WHEN v_admin THEN p.profit_in_window END AS profit_w,
           CASE WHEN v_admin THEN p.orders_missing_cost END AS missing_w
    FROM public.customer_rfm_snapshots x
    LEFT JOIN public.customer_rfm_profit p ON p.integration_id = x.integration_id AND p.customer_id = x.customer_id
    WHERE x.integration_id = p_integration_id AND x.reference_date = v_ref
  ), act AS (
    SELECT * FROM s WHERE s.in_window
  ), seg AS (
    SELECT a.segment_name, count(*)::int AS customers, sum(a.revenue_w) AS revenue, sum(a.profit_w) AS profit,
           avg(a.recency_days) AS avg_rec, avg(a.orders_w) AS avg_orders, avg(a.revenue_w) AS avg_rev,
           sum(a.coupon_w) AS coupon_orders, sum(a.orders_w) FILTER (WHERE a.coupon_w IS NOT NULL) AS orders_with_info
    FROM act a GROUP BY a.segment_name
  ), cats AS (
    SELECT a.segment_name, c.category_name, count(DISTINCT c.customer_id)::int AS n,
           row_number() OVER (PARTITION BY a.segment_name ORDER BY count(DISTINCT c.customer_id) DESC, c.category_name) AS rk
    FROM act a
    JOIN public.customer_rfm_category_snapshots c
      ON c.integration_id = p_integration_id AND c.customer_id = a.customer_id
    WHERE c.category_name <> 'Sem Categoria' AND c.last_order_date >= v_wstart
    GROUP BY a.segment_name, c.category_name
  ), cell AS (
    SELECT a.r_score AS r, a.f_score AS f, a.segment_name, count(*)::int AS n, sum(a.revenue_w) AS rev, sum(a.profit_w) AS prof
    FROM act a GROUP BY a.r_score, a.f_score, a.segment_name
  ), mv AS (
    SELECT c.from_segment, c.to_segment, c.direction, count(*)::int AS n, coalesce(sum(c.revenue_total), 0) AS rev
    FROM public.rfm_segment_changes c
    WHERE c.integration_id = p_integration_id
      AND c.changed_on >= current_date - 30
      AND c.direction IS NOT NULL
    GROUP BY c.from_segment, c.to_segment, c.direction
  ), al AS (
    SELECT r.id, r.alert_type, r.title, r.description, r.severity, r.reference_date, r.is_read, r.created_at
    FROM public.rfm_alerts r
    WHERE r.integration_id = p_integration_id
      AND r.reference_date >= to_char(current_date - 30, 'YYYY-MM-DD')
      AND r.alert_type IN ('best_cooling', 'best_lost', 'new_not_returning', 'reactivated', 'repurchase_drop')
    ORDER BY r.reference_date DESC, r.created_at DESC
    LIMIT 10
  )
  SELECT jsonb_build_object(
    'integration_id', p_integration_id,
    'reference_date', to_char(v_ref, 'YYYY-MM-DD'),
    'computed_at', coalesce(v_eff->>'computed_at',
                            (SELECT to_char(max(x.updated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
                             FROM public.customer_rfm_snapshots x WHERE x.integration_id = p_integration_id)),
    'settings', v_settings,
    'effective', v_eff,
    'can_edit', v_admin,
    'profit', CASE WHEN v_admin THEN (
      SELECT jsonb_build_object(
        'computed', EXISTS (SELECT 1 FROM public.customer_rfm_profit cp WHERE cp.integration_id = p_integration_id),
        'active', round(coalesce(sum(s.profit_w) FILTER (WHERE s.in_window), 0), 2),
        'orders_active', coalesce(sum(s.orders_w) FILTER (WHERE s.in_window), 0)::int,
        'orders_missing_cost', coalesce(sum(s.missing_w) FILTER (WHERE s.in_window), 0)::int,
        'fees_configured', coalesce(v_fees, false),
        'tax_configured', coalesce(v_tax, false)
      ) FROM s) END,
    'totals', (
      SELECT jsonb_build_object(
        'customers_all', count(*)::int,
        'customers_active', count(*) FILTER (WHERE s.in_window)::int,
        'customers_historic', count(*) FILTER (WHERE NOT s.in_window)::int,
        'revenue_active', round(coalesce(sum(s.revenue_w) FILTER (WHERE s.in_window), 0), 2),
        'revenue_historic', round(coalesce(sum(s.revenue_all) FILTER (WHERE NOT s.in_window), 0), 2),
        'repeat_rate_active', coalesce(round(100.0 * count(*) FILTER (WHERE s.in_window AND s.orders_w >= 2)
                                             / nullif(count(*) FILTER (WHERE s.in_window), 0), 1), 0),
        'avg_ticket_active', coalesce(round(sum(s.revenue_w) FILTER (WHERE s.in_window)
                                            / nullif(sum(s.orders_w) FILTER (WHERE s.in_window), 0), 2), 0),
        'window_start', to_char(v_wstart, 'YYYY-MM-DD')
      ) FROM s
    ),
    'groups', (
      SELECT jsonb_agg(jsonb_build_object(
               'key', g.key,
               'customers', coalesce((SELECT sum(sg.customers) FROM seg sg JOIN cat ON cat.name = sg.segment_name WHERE cat.grp = g.key), 0)::int,
               'revenue', round(coalesce((SELECT sum(sg.revenue) FROM seg sg JOIN cat ON cat.name = sg.segment_name WHERE cat.grp = g.key), 0), 2),
               'profit', CASE WHEN v_admin THEN round(coalesce((SELECT sum(sg.profit) FROM seg sg JOIN cat ON cat.name = sg.segment_name WHERE cat.grp = g.key), 0), 2) END
             ) ORDER BY g.ord)
      FROM grps g
    ),
    'segments', (
      SELECT jsonb_agg(jsonb_build_object(
               'name', cat.name,
               'group', cat.grp,
               'customers', coalesce(sg.customers, 0),
               'revenue', round(coalesce(sg.revenue, 0), 2),
               'profit', CASE WHEN v_admin THEN round(coalesce(sg.profit, 0), 2) END,
               'avg_recency_days', round(coalesce(sg.avg_rec, 0), 1),
               'avg_orders', round(coalesce(sg.avg_orders, 0), 2),
               'avg_revenue', round(coalesce(sg.avg_rev, 0), 2),
               'coupon_share', CASE WHEN coalesce(sg.orders_with_info, 0) > 0
                                    THEN round(100.0 * sg.coupon_orders / sg.orders_with_info, 1) END,
               'top_categories', coalesce((
                  SELECT jsonb_agg(jsonb_build_object('name', ct.category_name, 'customers', ct.n) ORDER BY ct.rk)
                  FROM cats ct WHERE ct.segment_name = cat.name AND ct.rk <= 3), '[]'::jsonb)
             ) ORDER BY cat.rank)
      FROM cat LEFT JOIN seg sg ON sg.segment_name = cat.name
    ),
    'grid', (
      SELECT jsonb_agg(jsonb_build_object(
               'r', gr.r, 'f', gf.f,
               'customers', coalesce((SELECT sum(c.n) FROM cell c WHERE c.r = gr.r AND c.f = gf.f), 0)::int,
               'revenue', round(coalesce((SELECT sum(c.rev) FROM cell c WHERE c.r = gr.r AND c.f = gf.f), 0), 2),
               'profit', CASE WHEN v_admin THEN round(coalesce((SELECT sum(c.prof) FROM cell c WHERE c.r = gr.r AND c.f = gf.f), 0), 2) END,
               'segments', coalesce((
                  SELECT jsonb_agg(jsonb_build_object('name', c.segment_name, 'customers', c.n) ORDER BY c.n DESC, c.segment_name)
                  FROM cell c WHERE c.r = gr.r AND c.f = gf.f), '[]'::jsonb)
             ) ORDER BY gr.r DESC, gf.f)
      FROM generate_series(1, 5) AS gr(r) CROSS JOIN generate_series(1, 5) AS gf(f)
    ),
    'movement', jsonb_build_object(
      'days', 30,
      'up', coalesce((SELECT sum(m.n) FROM mv m WHERE m.direction = 'up'), 0)::int,
      'down', coalesce((SELECT sum(m.n) FROM mv m WHERE m.direction = 'down'), 0)::int,
      'transitions', coalesce((
         SELECT jsonb_agg(jsonb_build_object('from', m.from_segment, 'to', m.to_segment, 'customers', m.n,
                                             'revenue', round(m.rev, 2), 'direction', m.direction)
                          ORDER BY m.n DESC, m.from_segment, m.to_segment)
         FROM mv m), '[]'::jsonb)
    ),
    'alerts', coalesce((
       SELECT jsonb_agg(jsonb_build_object('id', a.id, 'alert_type', a.alert_type, 'title', a.title,
                                           'description', a.description, 'severity', a.severity,
                                           'reference_date', a.reference_date, 'is_read', a.is_read)
                        ORDER BY a.reference_date DESC, a.created_at DESC)
       FROM al a), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;


--
-- Name: get_sales_analytics(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_sales_analytics(_tenant_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    SET "TimeZone" TO 'America/Sao_Paulo'
    AS $$
DECLARE
  _since timestamptz := now() - interval '30 days';
  _result jsonb;
BEGIN
  IF NOT public.caller_has_tenant(_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  WITH li AS (
    SELECT o.id, o.created_at_remote AS at, o.status_name,
           coalesce((o.totals_json->>'total')::numeric, 0) AS revenue,
           public.li_status_is_sale(o.status_name) AS sale
    FROM public.li_orders o
    WHERE o.tenant_id = _tenant_id AND o.created_at_remote >= _since
  ),
  bl AS (
    SELECT o.id, o.data_criacao AS at, coalesce(o.valor_total, 0) AS revenue,
           public.bling_status_is_sale(o.integration_id, o.situacao_id) AS sale
    FROM public.bling_orders o
    WHERE o.tenant_id = _tenant_id AND o.data_criacao >= _since
      AND NOT public.bling_order_is_li_copy(o.tenant_id, o.numero_loja)
  ),
  sales AS (
    SELECT 'li'::text AS source, id, at, revenue FROM li WHERE sale
    UNION ALL
    SELECT 'bling'::text, id, at, revenue FROM bl WHERE sale
  ),
  days AS (
    SELECT (current_date - g)::date AS d FROM generate_series(13, 0, -1) AS g
  ),
  ticket AS (
    SELECT d.d, coalesce(sum(s.revenue), 0) AS total, count(s.id) AS n
    FROM days d
    LEFT JOIN sales s ON s.at::date = d.d
    GROUP BY d.d
  ),
  products AS (
    SELECT coalesce(nullif(i.name, ''), 'Sem nome') AS name,
           coalesce(i.price, 0) * coalesce(i.qty, 0) AS revenue, coalesce(i.qty, 0)::numeric AS qty
    FROM li JOIN public.li_order_items i ON i.order_id = li.id
    WHERE li.sale
    UNION ALL
    SELECT coalesce(nullif(i.produto_nome, ''), 'Sem nome'), coalesce(i.valor_total, 0), coalesce(i.quantidade, 0)
    FROM bl JOIN public.bling_order_items i ON i.order_id = bl.id
    WHERE bl.sale
  ),
  -- agrupado pelo rótulo mostrado (30 letras): o mesmo produto vendido na LI e no Bling (nomes de variação
  -- diferentes) aparecia duas vezes com o mesmo rótulo
  top_products AS (
    SELECT left(name, 30) AS name, sum(revenue) AS revenue, round(sum(qty), 2) AS quantity
    FROM products GROUP BY left(name, 30)
    ORDER BY sum(revenue) DESC
    LIMIT 8
  ),
  totals AS (
    SELECT
      (SELECT coalesce(sum(revenue), 0) FROM li WHERE sale) AS li_revenue,
      (SELECT count(*) FROM li WHERE sale) AS li_orders,
      (SELECT coalesce(sum(revenue), 0) FROM bl WHERE sale) AS bl_revenue,
      (SELECT count(*) FROM bl WHERE sale) AS bl_orders,
      (SELECT count(*) FROM li) + (SELECT count(*) FROM bl) AS all_orders,
      (SELECT count(*) FROM li WHERE sale AND status_name = 'Pedido Entregue') AS li_delivered
  )
  SELECT jsonb_build_object(
    'revenueByChannel', (
      SELECT coalesce(jsonb_agg(ch ORDER BY ord), '[]'::jsonb) FROM (
        SELECT 1 AS ord, jsonb_build_object('name', 'Loja Integrada', 'revenue', round(t.li_revenue, 2), 'orders', t.li_orders) AS ch
        FROM totals t WHERE t.li_revenue > 0
        UNION ALL
        SELECT 2, jsonb_build_object('name', 'Bling', 'revenue', round(t.bl_revenue, 2), 'orders', t.bl_orders)
        FROM totals t WHERE t.bl_revenue > 0
      ) x),
    'ticketEvolution', (
      SELECT jsonb_agg(jsonb_build_object('date', to_char(tk.d, 'YYYY-MM-DD'),
        'ticket', CASE WHEN tk.n > 0 THEN round(tk.total / tk.n) ELSE 0 END) ORDER BY tk.d)
      FROM ticket tk),
    'topProducts', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('name', tp.name, 'revenue', round(tp.revenue, 2), 'quantity', tp.quantity)
        ORDER BY tp.revenue DESC), '[]'::jsonb)
      FROM top_products tp),
    'conversionFunnel', (
      SELECT jsonb_build_array(
        jsonb_build_object('stage', 'Pedidos Totais', 'value', t.all_orders),
        jsonb_build_object('stage', 'Pedidos Efetivos', 'value', t.li_orders + t.bl_orders),
        jsonb_build_object('stage', 'Entregues', 'value', t.li_delivered + t.bl_orders))
      FROM totals t),
    'totalRevenue', (SELECT round(t.li_revenue + t.bl_revenue, 2) FROM totals t),
    'totalOrders', (SELECT t.li_orders + t.bl_orders FROM totals t),
    'avgTicket', (SELECT CASE WHEN t.li_orders + t.bl_orders > 0
                    THEN round((t.li_revenue + t.bl_revenue) / (t.li_orders + t.bl_orders), 2) ELSE 0 END FROM totals t)
  ) INTO _result;

  RETURN _result;
END
$$;


--
-- Name: get_sales_origin(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_sales_origin(_tenant_id uuid, _days integer DEFAULT 30) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    SET "TimeZone" TO 'America/Sao_Paulo'
    AS $_$
DECLARE
  _d int := least(greatest(coalesce(_days, 30), 1), 365);
  _since timestamptz;
  _result jsonb;
BEGIN
  IF NOT public.caller_has_tenant(_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  _since := date_trunc('day', now()) - make_interval(days => _d - 1);

  WITH ord AS MATERIALIZED (
    SELECT o.id, o.order_number, o.created_at_remote AS at,
           coalesce((o.totals_json->>'total')::numeric, 0) AS revenue,
           nullif(btrim(o.raw_json->>'utm_campaign'), '') AS utm,
           nullif(upper(btrim(o.raw_json->'cupom_desconto'->>'codigo')), '') AS coupon,
           nullif(lower(btrim(coalesce(nullif(o.raw_json->>'cliente_email', ''), c.email, ''))), '') AS email,
           public.br_phone_match_key(coalesce(nullif(o.raw_json->>'cliente_telefone', ''), c.phone)) AS phone_key,
           nullif(split_part(btrim(coalesce(c.name, o.raw_json->>'cliente_nome', '')), ' ', 1), '') AS first_name
    FROM public.li_orders o
    LEFT JOIN public.li_customers c ON c.id = o.customer_id
    WHERE o.tenant_id = _tenant_id
      AND o.created_at_remote >= _since
      AND public.li_status_is_sale(o.status_name)
  ),
  touches AS MATERIALIZED (
    SELECT t.sent_at AS at, t.email, public.br_phone_match_key(t.phone) AS phone_key, t.channel AS via,
           CASE t.purpose
             WHEN 'birthday' THEN 'aniversario' WHEN 'cashback' THEN 'cashback' WHEN 'cashback_reminder' THEN 'cashback'
             WHEN 'reactivation' THEN 'reativacao' WHEN 'recovery' THEN 'recuperacao' WHEN 'welcome' THEN 'recuperacao'
             WHEN 'campaign' THEN 'email' WHEN 'bulk' THEN 'disparo'
           END AS channel
    FROM public.customer_touches t
    WHERE t.tenant_id = _tenant_id AND t.sent_at >= _since - interval '15 days' AND t.purpose <> 'order_status'
    UNION ALL
    -- conversa que o próprio cliente começou no WhatsApp (as respostas às automações já contam acima)
    SELECT cv.created_at, lower(ct.email), public.br_phone_match_key(ct.phone), 'whatsapp', 'atendimento'
    FROM public.conversations cv
    JOIN public.contacts ct ON ct.id = cv.contact_id
    WHERE cv.tenant_id = _tenant_id AND cv.source = 'organic' AND cv.created_at >= _since - interval '15 days'
  ),
  ga4 AS MATERIALIZED (
    SELECT g.transaction_id, g.session_source, g.session_medium, g.first_source, g.first_medium,
           public.ga4_origin_channel(g.session_source, g.session_medium, g.session_campaign, g.session_channel_group) AS channel
    FROM public.ga4_order_sources g
    WHERE g.tenant_id = _tenant_id AND g.transaction_id IN (SELECT order_number FROM ord)
  ),
  tagged AS (
    SELECT min(o.created_at_remote) AS at FROM public.li_orders o
    WHERE o.tenant_id = _tenant_id AND o.created_at_remote >= _since AND nullif(btrim(o.raw_json->>'utm_campaign'), '') IS NOT NULL
  ),
  coupons AS (
    SELECT DISTINCT ON (upper(g.coupon_code)) upper(g.coupon_code) AS code, g.origin_type
    FROM public.generated_coupons g
    WHERE g.tenant_id = _tenant_id AND upper(g.coupon_code) IN (SELECT coupon FROM ord WHERE coupon IS NOT NULL)
    ORDER BY upper(g.coupon_code), g.created_at DESC
  ),
  camps AS (
    SELECT DISTINCT ON (g.campaign_id::text) g.campaign_id::text AS id, g.name
    FROM public.google_ads_campaigns g
    WHERE g.tenant_id = _tenant_id
    ORDER BY g.campaign_id::text, g.synced_at DESC NULLS LAST
  ),
  mail AS (
    SELECT DISTINCT public.utm_slug(e.internal_name) AS slug
    FROM public.email_campaigns e
    WHERE e.tenant_id = _tenant_id AND coalesce(e.internal_name, '') <> ''
  ),
  enriched AS (
    SELECT o.*, cp.origin_type, lt.channel AS touch_channel, lt.via AS touch_via, lt.at AS touch_at,
           ga.channel AS ga4_channel, ga.session_source AS ga4_source, ga.session_medium AS ga4_medium,
           ga.first_source AS ga4_first_source, ga.first_medium AS ga4_first_medium,
           CASE
             WHEN o.utm IS NULL THEN NULL
             WHEN o.utm ~ '^\d{5,}' THEN 'google_ads'
             WHEN lower(o.utm) = 'googlemerchant' THEN 'google_shopping'
             WHEN lower(o.utm) LIKE 'crm-aniversario%' THEN 'aniversario'
             WHEN lower(o.utm) LIKE 'crm-cashback%' THEN 'cashback'
             WHEN lower(o.utm) LIKE 'crm-reativacao%' THEN 'reativacao'
             WHEN lower(o.utm) LIKE 'crm-disparo%' THEN 'disparo'
             WHEN lower(o.utm) ~ '-crm$' THEN 'recuperacao'
             WHEN lower(o.utm) ~ '^(carrinho|produto|pedido)-abandonad' THEN 'loja_automatica'
             WHEN lower(o.utm) IN (SELECT slug FROM mail) THEN 'email'
             WHEN lower(o.utm) LIKE 'instagram%' THEN 'instagram'
             WHEN lower(o.utm) LIKE 'whatsapp%' THEN 'whatsapp_link'
             WHEN lower(o.utm) LIKE 'google-perfil%' THEN 'google_perfil'
             ELSE 'outro_link'
           END AS link_channel,
           CASE cp.origin_type
             WHEN 'birthday' THEN 'aniversario' WHEN 'cashback' THEN 'cashback' WHEN 'reactivation' THEN 'reativacao'
             WHEN 'recovery' THEN 'recuperacao' WHEN 'welcome' THEN 'recuperacao' WHEN 'email_campaign' THEN 'email'
             WHEN 'loyalty' THEN 'fidelidade'
           END AS coupon_channel
    FROM ord o
    LEFT JOIN coupons cp ON cp.code = o.coupon
    LEFT JOIN ga4 ga ON ga.transaction_id = o.order_number
    LEFT JOIN LATERAL (
      SELECT t.channel, t.via, t.at
      FROM touches t
      WHERE t.at <= o.at AND t.at >= o.at - interval '15 days'
        AND ((o.email IS NOT NULL AND t.email = o.email) OR (o.phone_key IS NOT NULL AND t.phone_key = o.phone_key))
      ORDER BY t.at DESC
      LIMIT 1
    ) lt ON true
  ),
  cls AS (
    SELECT e.*,
           coalesce(e.coupon_channel, e.link_channel, e.touch_channel, e.ga4_channel,
                    CASE WHEN e.coupon IS NOT NULL THEN 'cupom_loja' END, 'sem_rastro') AS channel,
           CASE
             WHEN e.coupon_channel IS NOT NULL THEN 'cupom'
             WHEN e.link_channel IS NOT NULL THEN 'link'
             WHEN e.touch_channel IS NOT NULL THEN 'mensagem'
             WHEN e.ga4_channel IS NOT NULL THEN 'ga4'
             WHEN e.coupon IS NOT NULL THEN 'cupom_loja'
             ELSE 'nenhum'
           END AS evidence
    FROM enriched e
  )
  SELECT jsonb_build_object(
    'days', _d,
    'since', _since::date,
    -- endereço da loja para o gerador de link com etiqueta da tela
    'store_url', (
      SELECT i.metadata->>'store_url' FROM public.integrations i
      WHERE i.tenant_id = _tenant_id AND i.type = 'loja_integrada' AND coalesce(i.metadata->>'store_url', '') <> ''
      ORDER BY i.created_at LIMIT 1
    ),
    -- 1º pedido do período (pago ou não) com etiqueta: antes dele a loja não gravava a origem (Use Chronic: 12/11/2026)
    'first_tagged_at', (SELECT min(t.at) FROM tagged t),
    'untagged_before_first', (SELECT count(*) FROM ord WHERE utm IS NULL AND at < (SELECT min(t.at) FROM tagged t)),
    -- última leitura do GA4 (null = loja sem GA4 ligado)
    'ga4_updated_at', (SELECT max(g.fetched_at) FROM public.ga4_order_sources g WHERE g.tenant_id = _tenant_id),
    'orders_total', (SELECT count(*) FROM cls),
    'revenue_total', (SELECT coalesce(sum(revenue), 0) FROM cls),
    -- certa = cupom do CRM ou link marcado; provável = mensagem nossa antes ou origem vista pelo GA4; desconhecida = cupom da loja ou nada
    'confidence', (
      SELECT coalesce(jsonb_object_agg(s.lvl, jsonb_build_object('orders', s.n, 'revenue', s.rev)), '{}'::jsonb)
      FROM (
        SELECT CASE WHEN evidence IN ('cupom', 'link') THEN 'certa' WHEN evidence IN ('mensagem', 'ga4') THEN 'provavel' ELSE 'desconhecida' END AS lvl,
               count(*) AS n, sum(revenue) AS rev
        FROM cls GROUP BY 1
      ) s
    ),
    'channels', (
      SELECT coalesce(jsonb_agg(jsonb_build_object('channel', s.channel, 'orders', s.n, 'revenue', s.rev, 'certain', s.certain)
                                ORDER BY s.rev DESC, s.n DESC), '[]'::jsonb)
      FROM (
        SELECT channel, count(*) AS n, sum(revenue) AS rev, count(*) FILTER (WHERE evidence IN ('cupom', 'link')) AS certain
        FROM cls GROUP BY channel
      ) s
    ),
    'orders', (
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'number', x.order_number, 'at', x.at, 'revenue', x.revenue, 'first_name', x.first_name,
               'channel', x.channel, 'evidence', x.evidence, 'utm', x.utm, 'coupon', x.coupon, 'coupon_origin', x.origin_type,
               'google_campaign', (SELECT cm.name FROM camps cm WHERE cm.id = x.utm),
               'touch_channel', x.touch_channel, 'touch_via', x.touch_via, 'touch_at', x.touch_at,
               'ga4_source', x.ga4_source, 'ga4_medium', x.ga4_medium,
               'ga4_first_source', x.ga4_first_source, 'ga4_first_medium', x.ga4_first_medium
             ) ORDER BY x.at DESC), '[]'::jsonb)
      FROM (SELECT * FROM cls ORDER BY at DESC LIMIT 500) x
    )
  ) INTO _result;

  RETURN _result;
END;
$_$;


--
-- Name: get_tenant_token_balance(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_tenant_token_balance(_tenant_id uuid) RETURNS integer
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT COALESCE(balance, 0) FROM public.tenant_tokens WHERE tenant_id = _tenant_id AND public.caller_has_tenant(_tenant_id);
$$;


--
-- Name: get_touch_summary(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_touch_summary(p_tenant_id uuid, p_days integer DEFAULT 7) RETURNS TABLE(purpose text, channel text, touches integer, people integer)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT public.caller_has_tenant(p_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT t.purpose, t.channel, count(*)::int, count(DISTINCT COALESCE(t.email, t.phone))::int
  FROM public.customer_touches t
  WHERE t.tenant_id = p_tenant_id AND t.sent_at >= now() - make_interval(days => p_days)
  GROUP BY 1, 2 ORDER BY 3 DESC;
END;
$$;


--
-- Name: get_user_tenant_id(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_user_tenant_id(_user_id uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT COALESCE(
    -- 1. Explicit active tenant (if user still has access)
    (
      SELECT p.active_tenant_id 
      FROM public.profiles p 
      WHERE p.user_id = _user_id 
        AND p.active_tenant_id IS NOT NULL
        AND (
          EXISTS (SELECT 1 FROM public.tenants t WHERE t.id = p.active_tenant_id AND t.owner_id = _user_id)
          OR EXISTS (SELECT 1 FROM public.team_members tm WHERE tm.tenant_id = p.active_tenant_id AND tm.user_id = _user_id)
        )
    ),
    -- 2. Fallback: tenant where user is owner
    (SELECT id FROM public.tenants WHERE owner_id = _user_id LIMIT 1),
    -- 3. Fallback: tenant via team membership
    (SELECT tenant_id FROM public.team_members WHERE user_id = _user_id LIMIT 1)
  );
$$;


--
-- Name: get_user_tenants(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_user_tenants(_user_id uuid) RETURNS TABLE(tenant_id uuid, tenant_name text, role text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  -- Tenants owned by user
  SELECT t.id AS tenant_id, t.name AS tenant_name, 'owner'::text AS role
  FROM public.tenants t
  WHERE public.caller_is_user(_user_id) AND t.owner_id = _user_id
  UNION
  -- Tenants via team membership
  SELECT tm.tenant_id, t.name AS tenant_name, tm.role::text
  FROM public.team_members tm
  JOIN public.tenants t ON t.id = tm.tenant_id
  WHERE public.caller_is_user(_user_id) AND tm.user_id = _user_id;
$$;


--
-- Name: get_waitlist_panel(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.get_waitlist_panel(p_tenant_id uuid, p_limit integer DEFAULT 200) RETURNS TABLE(product_id bigint, parent_id bigint, sku text, name text, subscribers integer, snapshot_stock integer, current_stock integer, delta_7d integer, restocked boolean, image_url text, snapshot_date date)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_date date;
BEGIN
  IF NOT public.caller_has_tenant(p_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT max(s.snapshot_date) INTO v_date FROM public.li_waitlist_snapshots s WHERE s.tenant_id = p_tenant_id;
  IF v_date IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT c.product_id, c.parent_id, c.sku, c.name, c.subscribers, c.stock,
         p.stock,
         c.subscribers - COALESCE(prev.subscribers, c.subscribers),
         (COALESCE(p.stock, c.stock, 0) > 0 AND EXISTS (SELECT 1 FROM public.li_waitlist_snapshots o
            WHERE o.tenant_id = p_tenant_id AND o.product_id = c.product_id AND o.snapshot_date >= v_date - 30 AND o.snapshot_date < v_date AND COALESCE(o.stock, 0) <= 0)),
         COALESCE(p.image_url, pp.image_url),
         c.snapshot_date
  FROM public.li_waitlist_snapshots c
  LEFT JOIN LATERAL (SELECT o.subscribers FROM public.li_waitlist_snapshots o
                      WHERE o.tenant_id = p_tenant_id AND o.product_id = c.product_id AND o.snapshot_date <= v_date - 7
                      ORDER BY o.snapshot_date DESC LIMIT 1) prev ON true
  LEFT JOIN public.li_products p ON p.integration_id = c.integration_id AND p.loja_integrada_product_id = c.product_id
  LEFT JOIN public.li_products pp ON pp.integration_id = c.integration_id AND pp.loja_integrada_product_id = c.parent_id
  WHERE c.tenant_id = p_tenant_id AND c.snapshot_date = v_date
  ORDER BY (COALESCE(p.stock, c.stock, 0) <= 0) DESC, c.subscribers DESC
  LIMIT p_limit;
END;
$$;


--
-- Name: google_ads_copy_facts(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.google_ads_copy_facts(p_account uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  v_tenant uuid;
  v_res jsonb;
BEGIN
  SELECT tenant_id INTO v_tenant FROM google_ads_accounts WHERE id = p_account;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'conta nao encontrada'; END IF;

  SELECT jsonb_build_object(
    'colors', COALESCE((SELECT jsonb_agg(c ORDER BY q DESC) FROM (
        SELECT k.c, SUM(i.qty) AS q
        FROM unnest(ARRAY['preto','branco','verde','marrom','vermelho','bege','roxo','cinza','azul','amarelo','vinho','rosa','laranja']) AS k(c)
        JOIN li_order_items i ON lower(i.sku) LIKE '%' || k.c || '%'
        JOIN li_orders o ON o.id = i.order_id
        WHERE o.tenant_id = v_tenant AND o.status_name = 'Pedido Entregue' AND o.created_at_remote >= now() - interval '18 months'
        GROUP BY k.c HAVING SUM(i.qty) >= 50 ORDER BY 2 DESC LIMIT 4) y), '[]'::jsonb),
    'delivered_orders', (SELECT COUNT(*) FROM li_orders WHERE tenant_id = v_tenant AND status_name = 'Pedido Entregue'),
    'states_delivered', (SELECT COUNT(DISTINCT shipping_json->'address'->>'estado') FROM li_orders WHERE tenant_id = v_tenant AND status_name = 'Pedido Entregue'),
    'pix_orders_12m', (SELECT COUNT(*) FROM li_orders WHERE tenant_id = v_tenant AND status_name = 'Pedido Entregue'
                        AND payment_json->>'method' = 'Pix' AND created_at_remote >= now() - interval '12 months'),
    'card_installment_pct', (SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE COALESCE((payment_json->>'installments')::int, 1) > 1) / NULLIF(COUNT(*), 0), 1)
                              FROM li_orders WHERE tenant_id = v_tenant AND status_name = 'Pedido Entregue' AND payment_json->>'method' ILIKE '%cart%'),
    'product_types', COALESCE((SELECT jsonb_agg(t ORDER BY q DESC) FROM (
        SELECT initcap(split_part(i.name, ' ', 1)) AS t, SUM(i.qty) AS q
        FROM li_order_items i JOIN li_orders o ON o.id = i.order_id
        WHERE o.tenant_id = v_tenant AND o.status_name = 'Pedido Entregue' AND o.created_at_remote >= now() - interval '18 months'
        GROUP BY 1 HAVING SUM(i.qty) >= 10 ORDER BY 2 DESC LIMIT 5) x), '[]'::jsonb)
  ) INTO v_res;
  RETURN v_res;
END;
$$;


--
-- Name: google_ads_crm_economics(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.google_ads_crm_economics(p_account uuid, p_months integer DEFAULT 24) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $$
DECLARE
  v_tenant uuid;
  v_since timestamptz := now() - make_interval(months => LEAST(GREATEST(p_months, 3), 60));
  v_res jsonb;
  v_recon jsonb;
BEGIN
  SELECT tenant_id INTO v_tenant FROM google_ads_accounts WHERE id = p_account;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'conta nao encontrada'; END IF;

  WITH o AS (
    SELECT id, customer_id, created_at_remote,
      CASE WHEN public.li_status_is_sale(status_name) THEN 'valid'
           WHEN status_name = 'Pedido Cancelado' THEN 'cancelled'
           WHEN status_name LIKE 'Pagamento devolvido%' OR status_name LIKE '%chargeback%' THEN 'refunded'
           ELSE 'other' END AS kind,
      COALESCE((totals_json->>'subtotal')::numeric, 0) AS sub,
      COALESCE((totals_json->>'discount')::numeric, 0) AS disc,
      COALESCE((totals_json->>'shipping')::numeric, 0) AS ship,
      COALESCE((totals_json->>'total')::numeric, 0) AS tot,
      payment_json->>'method' AS pm
    FROM li_orders WHERE tenant_id = v_tenant AND created_at_remote >= v_since
  ),
  cogs AS (
    SELECT i.order_id, SUM(i.qty * COALESCE(p.cost_price, 0)) AS cogs, SUM(i.qty) AS units,
           SUM(i.qty) FILTER (WHERE p.cost_price IS NULL OR p.cost_price = 0) AS units_no_cost
    FROM li_order_items i
    LEFT JOIN li_products p ON p.loja_integrada_product_id = i.loja_integrada_product_id AND p.tenant_id = i.tenant_id
    WHERE i.tenant_id = v_tenant AND i.order_id IN (SELECT id FROM o WHERE kind = 'valid')
    GROUP BY 1
  ),
  v AS (SELECT o.*, c.cogs, c.units, c.units_no_cost FROM o JOIN cogs c ON c.order_id = o.id WHERE o.kind = 'valid'),
  cust AS (SELECT customer_id, COUNT(*) AS n FROM o WHERE kind = 'valid' AND customer_id IS NOT NULL GROUP BY 1)
  SELECT jsonb_build_object(
    'window_months', p_months,
    'orders_valid', (SELECT COUNT(*) FROM v),
    'orders_cancelled', (SELECT COUNT(*) FROM o WHERE kind = 'cancelled'),
    'orders_refunded', (SELECT COUNT(*) FROM o WHERE kind = 'refunded'),
    'revenue_valid', (SELECT ROUND(COALESCE(SUM(tot), 0), 2) FROM v),
    'revenue_refunded', (SELECT ROUND(COALESCE(SUM(tot), 0), 2) FROM o WHERE kind = 'refunded'),
    'avg_ticket', (SELECT ROUND(AVG(tot), 2) FROM v),
    'avg_discount', (SELECT ROUND(AVG(disc), 2) FROM v),
    'avg_shipping_charged', (SELECT ROUND(AVG(ship), 2) FROM v),
    'avg_units', (SELECT ROUND(AVG(units), 2) FROM v),
    'avg_cogs', (SELECT ROUND(AVG(cogs), 2) FROM v),
    'pct_units_without_cost', (SELECT ROUND(100.0 * SUM(units_no_cost) / NULLIF(SUM(units), 0), 1) FROM v),
    'product_margin_pct', (SELECT ROUND(100 * (1 - SUM(cogs) / NULLIF(SUM(sub - disc), 0)), 1) FROM v),
    'free_shipping_pct', (SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE ship = 0) / NULLIF(COUNT(*), 0), 1) FROM v),
    'cancel_pct', (SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE kind = 'cancelled') / NULLIF(COUNT(*) FILTER (WHERE kind IN ('valid','cancelled','refunded')), 0), 1) FROM o),
    'refund_pct', (SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE kind = 'refunded') / NULLIF(COUNT(*) FILTER (WHERE kind IN ('valid','refunded')), 0), 1) FROM o),
    'repeat_pct', (SELECT ROUND(100.0 * COUNT(*) FILTER (WHERE n > 1) / NULLIF(COUNT(*), 0), 1) FROM cust),
    'payment_mix', COALESCE((SELECT jsonb_agg(jsonb_build_object('method', pm, 'pct', pct) ORDER BY pct DESC)
        FROM (SELECT COALESCE(pm, 'n/d') AS pm, ROUND(100.0 * COUNT(*) / SUM(COUNT(*)) OVER (), 1) AS pct FROM v GROUP BY 1) m), '[]'::jsonb)
  ) INTO v_res;

  -- Conciliacao mensal dos ultimos 12 meses: gasto/conversoes/valor do Google x pedidos validos do CRM.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'month', m.month, 'google_cost', ROUND(COALESCE(g.cost, 0), 2), 'google_conversions', ROUND(COALESCE(g.conv, 0), 1),
      'google_value', ROUND(COALESCE(g.val, 0), 2), 'crm_orders', m.orders, 'crm_revenue', ROUND(m.revenue, 2)
    ) ORDER BY m.month), '[]'::jsonb) INTO v_recon
  FROM (
    SELECT date_trunc('month', created_at_remote)::date AS month, COUNT(*) AS orders, SUM((totals_json->>'total')::numeric) AS revenue
    FROM li_orders
    WHERE tenant_id = v_tenant AND created_at_remote >= date_trunc('month', now()) - interval '11 months'
      AND public.li_status_is_sale(status_name)
    GROUP BY 1
  ) m
  LEFT JOIN (
    SELECT month, SUM(cost_micros) / 1e6 AS cost, SUM(conversions) AS conv, SUM(conversions_value) AS val
    FROM google_ads_account_monthly WHERE account_id = p_account GROUP BY 1
  ) g ON g.month = m.month;

  RETURN jsonb_build_object('metrics', v_res, 'reconciliation', v_recon);
END;
$$;


--
-- Name: google_ads_term_split(uuid, text[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.google_ads_term_split(p_account uuid, p_brand_terms text[]) RETURNS TABLE(total_cost bigint, total_value numeric, total_conversions numeric, brand_cost bigint, brand_value numeric, brand_conversions numeric, zero_conv_cost bigint, zero_conv_terms bigint)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  WITH t AS (
    SELECT search_term, sum(cost_micros) AS cost, sum(conversions_value) AS val, sum(conversions) AS conv
    FROM public.google_ads_search_terms WHERE account_id = p_account GROUP BY search_term
  ), flagged AS (
    SELECT *, (cardinality(coalesce(p_brand_terms, '{}')) > 0 AND EXISTS (
      SELECT 1 FROM unnest(p_brand_terms) b WHERE length(b) >= 2 AND t.search_term ILIKE '%' || b || '%')) AS is_brand
    FROM t
  )
  SELECT coalesce(sum(cost), 0)::bigint, coalesce(sum(val), 0), coalesce(sum(conv), 0),
         coalesce(sum(cost) FILTER (WHERE is_brand), 0)::bigint, coalesce(sum(val) FILTER (WHERE is_brand), 0),
         coalesce(sum(conv) FILTER (WHERE is_brand), 0),
         coalesce(sum(cost) FILTER (WHERE conv = 0), 0)::bigint, count(*) FILTER (WHERE conv = 0 AND cost > 0)
  FROM flagged;
$$;


--
-- Name: google_ads_term_top(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.google_ads_term_top(p_account uuid, p_order text DEFAULT 'cost'::text, p_limit integer DEFAULT 50) RETURNS TABLE(search_term text, impressions bigint, clicks bigint, cost_micros bigint, conversions numeric, conversions_value numeric)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT t.search_term, sum(t.impressions)::bigint, sum(t.clicks)::bigint, sum(t.cost_micros)::bigint, sum(t.conversions), sum(t.conversions_value)
  FROM public.google_ads_search_terms t WHERE t.account_id = p_account
  GROUP BY t.search_term
  HAVING p_order <> 'waste' OR sum(t.conversions) = 0
  ORDER BY CASE WHEN p_order = 'revenue' THEN sum(t.conversions_value) ELSE sum(t.cost_micros) END DESC
  LIMIT least(greatest(p_limit, 1), 200);
$$;


--
-- Name: google_ads_term_zero(uuid, bigint, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.google_ads_term_zero(p_account uuid, p_min_cost_micros bigint, p_limit integer DEFAULT 30) RETURNS TABLE(search_term text, cost_micros bigint, clicks bigint, impressions bigint)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT search_term, sum(cost_micros)::bigint, sum(clicks)::bigint, sum(impressions)::bigint
  FROM public.google_ads_search_terms WHERE account_id = p_account
  GROUP BY search_term
  HAVING sum(conversions) = 0 AND sum(cost_micros) >= p_min_cost_micros
  ORDER BY sum(cost_micros) DESC
  LIMIT least(greatest(p_limit, 1), 200);
$$;


--
-- Name: handle_new_tenant_tokens(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.handle_new_tenant_tokens() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  INSERT INTO public.tenant_tokens (tenant_id, balance)
  VALUES (NEW.id, 100);

  INSERT INTO public.token_transactions (tenant_id, amount, type, description, balance_after)
  VALUES (NEW.id, 100, 'credit', 'Crédito inicial de boas-vindas', 100);

  RETURN NEW;
END;
$$;


--
-- Name: handle_new_user(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _tenant_id uuid;
BEGIN
  INSERT INTO public.profiles (user_id, company_name)
  VALUES (NEW.id, NEW.raw_user_meta_data ->> 'company_name');

  IF (NEW.raw_user_meta_data ->> 'is_team_member')::boolean IS NOT TRUE THEN
    IF NOT EXISTS (SELECT 1 FROM public.team_members WHERE user_id = NEW.id) THEN
      INSERT INTO public.tenants (owner_id, name)
      VALUES (NEW.id, COALESCE(NEW.raw_user_meta_data ->> 'company_name', 'Minha Empresa'))
      RETURNING id INTO _tenant_id;

      INSERT INTO public.team_members (tenant_id, user_id, role)
      VALUES (_tenant_id, NEW.id, 'admin');
    END IF;
  END IF;

  RETURN NEW;
END;
$$;


--
-- Name: has_enough_tokens(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.has_enough_tokens(_tenant_id uuid, _amount integer) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT COALESCE(balance, 0) >= _amount FROM public.tenant_tokens WHERE tenant_id = _tenant_id AND public.caller_has_tenant(_tenant_id);
$$;


--
-- Name: has_module_permission(uuid, public.module_permission, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.has_module_permission(_user_id uuid, _module public.module_permission, _require_edit boolean DEFAULT false) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT 
    -- Owners have all permissions
    EXISTS (SELECT 1 FROM public.tenants WHERE owner_id = _user_id)
    OR
    -- Admins have all permissions
    EXISTS (
      SELECT 1 FROM public.team_members 
      WHERE user_id = _user_id AND role IN ('owner', 'admin')
    )
    OR
    -- Members need explicit permission
    EXISTS (
      SELECT 1 FROM public.member_permissions mp
      JOIN public.team_members tm ON tm.id = mp.team_member_id
      WHERE tm.user_id = _user_id 
        AND mp.permission = _module
        AND mp.can_view = true
        AND (NOT _require_edit OR mp.can_edit = true)
    );
$$;


--
-- Name: immutable_unaccent(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.immutable_unaccent(text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    SET search_path TO 'extensions', 'public'
    AS $_$ SELECT extensions.unaccent('extensions.unaccent'::regdictionary, $1) $_$;


--
-- Name: increment_campaign_unsubscribed(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.increment_campaign_unsubscribed(_campaign_id uuid, _tenant_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  UPDATE public.email_campaigns
  SET total_unsubscribed = COALESCE(total_unsubscribed, 0) + 1
  WHERE id = _campaign_id AND tenant_id = _tenant_id;
$$;


--
-- Name: increment_cta_click_count(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.increment_cta_click_count(p_cta_link_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  UPDATE instagram_cta_links
  SET click_count = COALESCE(click_count, 0) + 1
  WHERE id = p_cta_link_id;
$$;


--
-- Name: is_tenant_admin(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.is_tenant_admin(_user_id uuid, _tenant_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenants WHERE id = _tenant_id AND owner_id = _user_id
  ) OR EXISTS (
    SELECT 1 FROM public.team_members WHERE tenant_id = _tenant_id AND user_id = _user_id AND role IN ('owner', 'admin')
  );
$$;


--
-- Name: leave_team_memberships(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.leave_team_memberships(_user_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _removed_count integer := 0;
  _logs text[] := ARRAY[]::text[];
BEGIN
  _logs := array_append(_logs, 'Removendo participações em equipes...');

  -- Remove permissions first
  DELETE FROM public.member_permissions
  WHERE team_member_id IN (
    SELECT id FROM public.team_members WHERE user_id = _user_id
  );

  -- Remove team memberships
  WITH deleted AS (
    DELETE FROM public.team_members WHERE user_id = _user_id RETURNING id
  )
  SELECT count(*) INTO _removed_count FROM deleted;

  _logs := array_append(_logs, format('Removido de %s equipe(s)', _removed_count));
  _logs := array_append(_logs, '✅ Saiu de todas as equipes com sucesso');

  RETURN jsonb_build_object(
    'success', true,
    'removed_count', _removed_count,
    'logs', to_jsonb(_logs)
  );
END;
$$;


--
-- Name: li_status_is_sale(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.li_status_is_sale(_status text) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public'
    AS $$
  SELECT _status IS NOT NULL AND _status !~* '(cancel|devolvid|chargeback|estorn|reembols|aguardando|an[aá]lise|efetuado|recusad|n[aã]o aprovad)'
$$;


--
-- Name: link_me_shipments_to_orders(uuid, uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.link_me_shipments_to_orders(p_me_integration_id uuid, p_store_integration_id uuid, p_store_type text) RETURNS json
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_linked INTEGER := 0;
  v_total INTEGER := 0;
  v_already_linked INTEGER := 0;
BEGIN
  IF NOT (public.caller_is_trusted() OR (
        EXISTS (SELECT 1 FROM public.integrations i WHERE i.id = p_me_integration_id AND public.caller_has_tenant(i.tenant_id))
    AND EXISTS (SELECT 1 FROM public.integrations i WHERE i.id = p_store_integration_id AND public.caller_has_tenant(i.tenant_id)))) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- Count total
  SELECT COUNT(*) INTO v_total FROM me_shipments WHERE integration_id = p_me_integration_id;

  IF p_store_type = 'loja_integrada' THEN
    -- Count already linked
    SELECT COUNT(*) INTO v_already_linked FROM me_shipments 
    WHERE integration_id = p_me_integration_id AND li_order_id IS NOT NULL;

    -- Batch update
    WITH matched AS (
      UPDATE me_shipments ms
      SET li_order_id = lo.id
      FROM li_orders lo
      WHERE lo.integration_id = p_store_integration_id
        AND lo.order_number = ms.external_order_number
        AND ms.integration_id = p_me_integration_id
        AND ms.li_order_id IS NULL
        AND ms.external_order_number IS NOT NULL
      RETURNING ms.id
    )
    SELECT COUNT(*) INTO v_linked FROM matched;

  ELSIF p_store_type = 'bling' THEN
    SELECT COUNT(*) INTO v_already_linked FROM me_shipments 
    WHERE integration_id = p_me_integration_id AND bling_order_id IS NOT NULL;

    WITH matched AS (
      UPDATE me_shipments ms
      SET bling_order_id = bo.id
      FROM bling_orders bo
      WHERE bo.integration_id = p_store_integration_id
        AND bo.numero = ms.external_order_number
        AND ms.integration_id = p_me_integration_id
        AND ms.bling_order_id IS NULL
        AND ms.external_order_number IS NOT NULL
      RETURNING ms.id
    )
    SELECT COUNT(*) INTO v_linked FROM matched;
  END IF;

  RETURN json_build_object(
    'linked_now', v_linked,
    'already_linked', v_already_linked,
    'total', v_total
  );
END;
$$;


--
-- Name: loyalty_calculate(uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.loyalty_calculate(p_integration_id uuid, p_since timestamp with time zone DEFAULT NULL::timestamp with time zone) RETURNS json
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_tenant_id UUID;
  v_program   RECORD;
  v_integration RECORD;
  v_since     TIMESTAMPTZ;
  v_credited  INT;
  v_scanned   INT;
  v_batch_at  TIMESTAMPTZ;
BEGIN
  v_tenant_id := get_user_tenant_id(auth.uid());
  IF v_tenant_id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Não autenticado');
  END IF;

  SELECT * INTO v_program
  FROM loyalty_programs
  WHERE integration_id = p_integration_id
    AND tenant_id = v_tenant_id
    AND is_active = true
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'error', 'Programa de fidelidade não configurado');
  END IF;

  SELECT id, type INTO v_integration
  FROM integrations
  WHERE id = p_integration_id AND tenant_id = v_tenant_id;

  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'error', 'Integração não encontrada');
  END IF;

  v_since    := COALESCE(p_since, NOW() - INTERVAL '30 days');
  v_batch_at := NOW();  -- FIX: was clock_timestamp() (wall clock, > now()); use txn time so filter matches inserted rows

  IF v_integration.type = 'bling' THEN
    INSERT INTO loyalty_points (
      tenant_id, integration_id, customer_external_id,
      customer_name, customer_phone, points, type, description, order_id
    )
    SELECT
      v_tenant_id,
      p_integration_id,
      COALESCE(bo.customer_phone, bo.customer_name, ''),
      bo.customer_name,
      bo.customer_phone,
      GREATEST(1, FLOOR(
        bo.total_value::NUMERIC * v_program.points_per_brl *
        CASE WHEN EXISTS (
          SELECT 1 FROM customer_rfm_snapshots rr
          WHERE rr.integration_id = p_integration_id
            AND rr.segment_name = 'Champions'
            AND rr.customer_id::TEXT = COALESCE(bo.customer_phone, bo.customer_name, '')
        ) THEN v_program.champion_multiplier ELSE 1 END
      ))::INT,
      'earn',
      'Pedido #' || bo.bling_order_id::TEXT,
      bo.bling_order_id::TEXT
    FROM bling_orders bo
    WHERE bo.integration_id = p_integration_id
      AND bo.situation IN ('Em aberto', 'Atendido', 'Faturado')
      AND bo.created_at >= v_since
      AND COALESCE(bo.customer_phone, bo.customer_name, '') <> ''
      AND bo.total_value > 0
      AND NOT EXISTS (
        SELECT 1 FROM loyalty_points lp
        WHERE lp.integration_id = p_integration_id
          AND lp.type = 'earn'
          AND lp.order_id = bo.bling_order_id::TEXT
      )
    LIMIT 1000;

    GET DIAGNOSTICS v_credited = ROW_COUNT;

    SELECT COUNT(*) INTO v_scanned
    FROM bling_orders
    WHERE integration_id = p_integration_id
      AND situation IN ('Em aberto', 'Atendido', 'Faturado')
      AND created_at >= v_since;

  ELSE
    INSERT INTO loyalty_points (
      tenant_id, integration_id, customer_external_id,
      customer_name, customer_phone, points, type, description, order_id
    )
    SELECT
      v_tenant_id,
      p_integration_id,
      COALESCE(lo.customer_phone, lo.customer_name, lo.customer_id::TEXT, ''),
      lo.customer_name,
      lo.customer_phone,
      GREATEST(1, FLOOR(
        lo.valor_total::NUMERIC * v_program.points_per_brl *
        CASE WHEN EXISTS (
          SELECT 1 FROM customer_rfm_snapshots rr
          WHERE rr.integration_id = p_integration_id
            AND rr.segment_name = 'Champions'
            AND (rr.customer_id = lo.customer_id
              OR rr.customer_id::TEXT = COALESCE(lo.customer_phone, lo.customer_name, ''))
        ) THEN v_program.champion_multiplier ELSE 1 END
      ))::INT,
      'earn',
      'Pedido #' || lo.loja_integrada_order_id::TEXT,
      lo.loja_integrada_order_id::TEXT
    FROM li_orders lo
    WHERE lo.integration_id = p_integration_id
      AND lo.created_at >= v_since
      AND COALESCE(lo.customer_phone, lo.customer_name, lo.customer_id::TEXT, '') <> ''
      AND lo.valor_total > 0
      AND NOT EXISTS (
        SELECT 1 FROM loyalty_points lp
        WHERE lp.integration_id = p_integration_id
          AND lp.type = 'earn'
          AND lp.order_id = lo.loja_integrada_order_id::TEXT
      )
    LIMIT 1000;

    GET DIAGNOSTICS v_credited = ROW_COUNT;

    SELECT COUNT(*) INTO v_scanned
    FROM li_orders
    WHERE integration_id = p_integration_id
      AND created_at >= v_since;
  END IF;

  -- Enfileirar notificações WhatsApp para os pontos recém-creditados
  IF v_program.notify_via_whatsapp
     AND v_program.whatsapp_integration_id IS NOT NULL
     AND v_credited > 0
  THEN
    INSERT INTO message_queue (
      tenant_id, channel, recipient, message_content,
      whatsapp_integration_id, reference_type, metadata
    )
    SELECT
      v_tenant_id,
      'whatsapp',
      lp.customer_phone,
      REPLACE(
        REPLACE(
          REPLACE(
            v_program.notification_template_earn,
            '{{cliente_primeiro_nome}}', COALESCE(split_part(lp.customer_name, ' ', 1), 'Cliente')
          ),
          '{{pontos}}', lp.points::text
        ),
        '{{total_pontos}}', (
          SELECT COALESCE(SUM(lp2.points), 0)::text
          FROM loyalty_points lp2
          WHERE lp2.integration_id = p_integration_id
            AND lp2.customer_external_id = lp.customer_external_id
        )
      ),
      v_program.whatsapp_integration_id,
      'loyalty_earn',
      jsonb_build_object('integration_id', p_integration_id, 'points_earned', lp.points)
    FROM loyalty_points lp
    WHERE lp.integration_id = p_integration_id
      AND lp.type = 'earn'
      AND lp.created_at >= v_batch_at
      AND lp.customer_phone IS NOT NULL
      AND lp.customer_phone <> '';
  END IF;

  RETURN json_build_object('success', true, 'credited', v_credited, 'scanned', v_scanned);
END;
$$;


--
-- Name: loyalty_redeem(uuid, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.loyalty_redeem(p_integration_id uuid, p_customer_external_id text, p_points_to_redeem integer) RETURNS json
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_tenant_id    UUID;
  v_program      RECORD;
  v_balance      INT;
  v_coupon_value NUMERIC;
  v_coupon_code  TEXT;
  v_customer_name  TEXT;
  v_customer_phone TEXT;
  v_chars TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_i INT;
BEGIN
  v_tenant_id := get_user_tenant_id(auth.uid());
  IF v_tenant_id IS NULL THEN
    RETURN json_build_object('success', false, 'error', 'Não autenticado');
  END IF;

  IF p_points_to_redeem <= 0 THEN
    RETURN json_build_object('success', false, 'error', 'pointsToRedeem deve ser positivo');
  END IF;

  SELECT * INTO v_program
  FROM loyalty_programs
  WHERE integration_id = p_integration_id
    AND tenant_id = v_tenant_id
    AND is_active = true
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'error', 'Programa de fidelidade não configurado');
  END IF;

  IF p_points_to_redeem < v_program.min_points_redeem THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Mínimo para resgate: ' || v_program.min_points_redeem || ' pontos'
    );
  END IF;

  SELECT COALESCE(SUM(points), 0) INTO v_balance
  FROM loyalty_points
  WHERE integration_id = p_integration_id
    AND tenant_id = v_tenant_id
    AND customer_external_id = p_customer_external_id;

  IF v_balance < p_points_to_redeem THEN
    RETURN json_build_object(
      'success', false,
      'error', 'Saldo insuficiente (' || v_balance || ' pontos disponíveis)'
    );
  END IF;

  SELECT customer_name, customer_phone INTO v_customer_name, v_customer_phone
  FROM loyalty_points
  WHERE integration_id = p_integration_id
    AND customer_external_id = p_customer_external_id
    AND customer_name IS NOT NULL
  LIMIT 1;

  -- Gerar código do cupom: PONTOS + 6 chars aleatórios
  v_coupon_code := 'PONTOS';
  FOR v_i IN 1..6 LOOP
    v_coupon_code := v_coupon_code ||
      substr(v_chars, (floor(random() * length(v_chars)))::INT + 1, 1);
  END LOOP;

  v_coupon_value := ROUND(p_points_to_redeem * v_program.points_to_brl, 2);

  INSERT INTO generated_coupons (
    tenant_id, integration_id, coupon_code, discount_percentage,
    coupon_value, customer_name, customer_phone, source, coupon_type,
    coupon_description, expires_at, li_quantidade_usada, li_quantidade_uso_maximo
  ) VALUES (
    v_tenant_id, p_integration_id, v_coupon_code, 0,
    v_coupon_value, v_customer_name, v_customer_phone, 'loyalty', 'valor_absoluto',
    'Resgate de ' || p_points_to_redeem || ' pontos',
    NOW() + INTERVAL '90 days', 0, 1
  );

  INSERT INTO loyalty_points (
    tenant_id, integration_id, customer_external_id,
    customer_name, customer_phone, points, type, description, coupon_code
  ) VALUES (
    v_tenant_id, p_integration_id, p_customer_external_id,
    v_customer_name, v_customer_phone, -p_points_to_redeem,
    'redeem', 'Resgate de cupom ' || v_coupon_code, v_coupon_code
  );

  -- Enfileirar notificação WhatsApp de resgate
  IF v_program.notify_via_whatsapp
     AND v_program.whatsapp_integration_id IS NOT NULL
     AND v_customer_phone IS NOT NULL
     AND v_customer_phone <> ''
  THEN
    INSERT INTO message_queue (
      tenant_id, channel, recipient, message_content,
      whatsapp_integration_id, reference_type, metadata
    ) VALUES (
      v_tenant_id,
      'whatsapp',
      v_customer_phone,
      REPLACE(
        REPLACE(
          REPLACE(
            v_program.notification_template_redeem,
            '{{cupom_codigo}}', v_coupon_code
          ),
          '{{pontos}}', p_points_to_redeem::text
        ),
        '{{validade}}', TO_CHAR(NOW() + INTERVAL '90 days', 'DD/MM/YYYY')
      ),
      v_program.whatsapp_integration_id,
      'loyalty_redeem',
      jsonb_build_object(
        'integration_id', p_integration_id,
        'coupon_code', v_coupon_code,
        'coupon_value', v_coupon_value
      )
    );
  END IF;

  RETURN json_build_object(
    'success', true,
    'couponCode', v_coupon_code,
    'couponValue', v_coupon_value,
    'newBalance', v_balance - p_points_to_redeem
  );
END;
$$;


--
-- Name: map_evolution_status(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.map_evolution_status(status text) RETURNS text
    LANGUAGE plpgsql IMMUTABLE
    SET search_path TO 'public'
    AS $$
BEGIN
  RETURN CASE UPPER(status)
    WHEN 'PENDING' THEN 'pending'
    WHEN 'SENT' THEN 'sent'
    WHEN 'DELIVERY_ACK' THEN 'delivered'
    WHEN 'READ' THEN 'read'
    WHEN 'PLAYED' THEN 'read'
    WHEN 'FAILED' THEN 'failed'
    WHEN 'ERROR' THEN 'failed'
    ELSE LOWER(COALESCE(status, 'unknown'))
  END;
END;
$$;


--
-- Name: mark_coupon_redeemed(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_coupon_redeemed() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_code text;
BEGIN
  v_code := upper(btrim(NEW.raw_json->'cupom_desconto'->>'codigo'));
  IF v_code IS NULL OR v_code = '' THEN RETURN NEW; END IF;
  PERFORM public.recompute_coupon_usage(NEW.integration_id, v_code);
  RETURN NEW;
END;
$$;


--
-- Name: mark_shipping_labels_printed(uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mark_shipping_labels_printed(p_tenant_id uuid, p_user_id uuid, p_items jsonb) RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  v_count integer;
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'itens inválidos' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.shipping_label_prints AS s (tenant_id, provider, external_id, integration_id, order_number, last_printed_by)
  SELECT DISTINCT ON (i.provider, i.external_id)
         p_tenant_id, i.provider, i.external_id,
         -- integração só vale se for da mesma loja
         (SELECT g.id FROM public.integrations g WHERE g.id = i.integration_id AND g.tenant_id = p_tenant_id),
         left(i.order_number, 40), p_user_id
  FROM jsonb_to_recordset(p_items) AS i(provider text, external_id text, integration_id uuid, order_number text)
  WHERE i.provider IN ('enviali', 'melhor_envio') AND i.external_id IS NOT NULL
  ON CONFLICT ON CONSTRAINT uq_shipping_label_prints DO UPDATE
    SET last_printed_at = now(),
        print_count = s.print_count + 1,
        last_printed_by = EXCLUDED.last_printed_by,
        order_number = COALESCE(EXCLUDED.order_number, s.order_number);
  GET DIAGNOSTICS v_count = ROW_COUNT;

  -- etiqueta vence em ~15 dias: registro com mais de 120 dias não serve para nada
  DELETE FROM public.shipping_label_prints WHERE tenant_id = p_tenant_id AND last_printed_at < now() - interval '120 days';
  RETURN v_count;
END;
$$;


--
-- Name: mask_secret(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.mask_secret(_plaintext text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  SELECT CASE
    WHEN _plaintext IS NULL OR length(_plaintext) < 5 THEN '••••••••'
    ELSE '••••••••' || right(_plaintext, 4)
  END;
$$;


--
-- Name: me_shipments_link_order(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.me_shipments_link_order() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.li_order_id IS NULL AND NEW.bling_order_id IS NULL AND coalesce(NEW.external_order_number, '') <> '' THEN
    SELECT o.id INTO NEW.li_order_id
    FROM public.li_orders o
    WHERE o.tenant_id = NEW.tenant_id AND o.order_number = NEW.external_order_number
    ORDER BY o.created_at_remote DESC NULLS LAST
    LIMIT 1;

    IF NEW.li_order_id IS NULL THEN
      SELECT b.id INTO NEW.bling_order_id
      FROM public.bling_orders b
      WHERE b.tenant_id = NEW.tenant_id AND b.numero = NEW.external_order_number
      ORDER BY b.data_criacao DESC NULLS LAST
      LIMIT 1;
    END IF;
  END IF;
  RETURN NEW;
END
$$;


--
-- Name: process_churn_campaigns(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.process_churn_campaigns() RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_catalog'
    AS $$
DECLARE
  cfg           RECORD;
  cutoff_ts     TIMESTAMPTZ;
  campaign_id   UUID;
  eligible_cnt  INTEGER;
  inserted_cnt  INTEGER;
BEGIN
  FOR cfg IN
    SELECT id, tenant_id, churn_threshold, channel,
           whatsapp_integration_id, whatsapp_message, cooldown_days
    FROM public.churn_campaign_configs
    WHERE is_active = true
  LOOP
    cutoff_ts := NOW() - (cfg.cooldown_days || ' days')::INTERVAL;

    -- elegíveis: 1 linha por pessoa (snapshot mais recente), fora do período de espera, congelados numa
    -- tabela temporária para que a campanha e o registro de disparos usem exatamente a mesma lista
    DROP TABLE IF EXISTS _churn_eligible;
    CREATE TEMP TABLE _churn_eligible ON COMMIT DROP AS
      SELECT e.*
      FROM public.churn_at_risk_customers(cfg.tenant_id, cfg.churn_threshold) e
      WHERE NOT EXISTS (
        SELECT 1 FROM public.churn_campaign_triggers t
        WHERE t.config_id = cfg.id
          AND t.triggered_at >= cutoff_ts
          AND customer_key(t.customer_email, t.customer_phone) = customer_key(e.customer_email, e.customer_phone)
      )
      ORDER BY e.churn_probability DESC, e.revenue_total DESC NULLS LAST
      LIMIT 500;

    SELECT COUNT(*) INTO eligible_cnt FROM _churn_eligible;
    CONTINUE WHEN eligible_cnt = 0;

    IF cfg.channel = 'whatsapp'
       AND cfg.whatsapp_integration_id IS NOT NULL
       AND cfg.whatsapp_message IS NOT NULL
    THEN
      INSERT INTO public.bulk_campaigns (
        tenant_id, name, message_template, whatsapp_integration_id,
        delay_seconds, delay_max_seconds, total_contacts, tokens_per_message,
        status, scheduled_at
      ) VALUES (
        cfg.tenant_id,
        'Anti-Churn ' || TO_CHAR(NOW() AT TIME ZONE 'America/Sao_Paulo', 'DD/MM/YYYY'),
        cfg.whatsapp_message,
        cfg.whatsapp_integration_id,
        120, 360,
        eligible_cnt, 2,
        'scheduled', NOW()
      ) RETURNING id INTO campaign_id;

      INSERT INTO public.campaign_contacts (campaign_id, tenant_id, name, phone, variables, status)
      SELECT
        campaign_id, cfg.tenant_id, customer_name,
        REGEXP_REPLACE(COALESCE(customer_phone, ''), '\D', '', 'g'),
        JSONB_BUILD_OBJECT(
          'nome',          COALESCE(customer_name, ''),
          'primeiro_nome', SPLIT_PART(COALESCE(customer_name, ''), ' ', 1),
          'email',         COALESCE(customer_email, '')
        ),
        'pending'
      FROM _churn_eligible;

      GET DIAGNOSTICS inserted_cnt = ROW_COUNT;
      UPDATE public.bulk_campaigns SET total_contacts = inserted_cnt WHERE id = campaign_id;

      INSERT INTO public.churn_campaign_triggers
        (tenant_id, config_id, customer_id, customer_name, customer_email, customer_phone, churn_probability, channel)
      SELECT cfg.tenant_id, cfg.id, customer_id, customer_name, customer_email, customer_phone,
             churn_probability, cfg.channel
      FROM _churn_eligible;

      UPDATE public.churn_campaign_configs SET last_run_at = NOW(), updated_at = NOW() WHERE id = cfg.id;
    END IF;
  END LOOP;
END;
$$;


--
-- Name: profit_li_payment_label(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.profit_li_payment_label(_tipo text, _nome text) RETURNS text
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public'
    AS $$
  SELECT CASE
    WHEN _tipo IN ('creditCard', 'instantPayment', 'bankInvoice') THEN
      CASE _tipo WHEN 'creditCard' THEN 'Cartão de crédito' WHEN 'instantPayment' THEN 'Pix' ELSE 'Boleto' END
      || coalesce(' (' || nullif(btrim(regexp_replace(coalesce(_nome, ''), 'cart[aã]o|boleto( banc[aá]rio)?|pix', '', 'gi')), '') || ')', '')
    WHEN coalesce(_tipo, '') ~* 'entrega' OR coalesce(_nome, '') ~* 'entrega' THEN 'Pagamento na entrega'
    ELSE coalesce(nullif(btrim(_nome), ''), nullif(btrim(_tipo), ''), 'Outra forma')
  END
$$;


--
-- Name: profit_order_lines(uuid, timestamp with time zone, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.profit_order_lines(_tenant_id uuid, _from timestamp with time zone, _to timestamp with time zone) RETURNS TABLE(source text, order_id uuid, order_number text, ordered_at timestamp with time zone, status text, customer text, revenue numeric, products_gross numeric, shipping_charged numeric, discount numeric, product_cost numeric, items integer, items_without_cost integer, payment_code text, payment_name text, installments integer, interest_paid_by_customer boolean, payment_fee numeric, payment_configured boolean, shipping_code text, shipping_name text, shipping_cost numeric, shipping_basis text, platform_fee numeric, tax numeric, packaging numeric, profit numeric)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    SET "TimeZone" TO 'America/Sao_Paulo'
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


--
-- Name: push_brl(numeric); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.push_brl(_v numeric) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $_$
  -- '.' e ',' do to_char não dependem do idioma do servidor; depois troca para o formato brasileiro
  SELECT 'R$ ' || translate(to_char(coalesce(_v, 0), 'FM999,999,990.00'), ',.', '.,')
$_$;


--
-- Name: push_enqueue_bling_sale(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.push_enqueue_bling_sale() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: push_enqueue_handoff(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.push_enqueue_handoff() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: push_enqueue_inbound_message(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.push_enqueue_inbound_message() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: push_enqueue_li_sale(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.push_enqueue_li_sale() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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
    concat_ws(' · ', _store, 'Pedido #' || NEW.order_number, public.push_short_name(NEW.raw_json->'cliente'->>'nome'), 'Loja Integrada',
              CASE WHEN public.push_li_is_cod(NEW.raw_json) THEN 'pagamento na entrega' END),
    '/sales/' || NEW.integration_id, 'sale-' || NEW.id, 'li_orders', NEW.id, 'sale:li:' || NEW.id
  )
  ON CONFLICT (dedupe_key) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_enqueue_li_sale (pedido %): %', NEW.id, SQLERRM;
  RETURN NULL;
END
$$;


--
-- Name: push_li_is_cod(jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.push_li_is_cod(_raw jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public'
    AS $$
  SELECT coalesce(_raw->'pagamentos'->0->'forma_pagamento'->>'codigo', '') ~* 'entrega'
      OR coalesce(_raw->'pagamentos'->0->'forma_pagamento'->>'nome', '') ~* 'na entrega'
$$;


--
-- Name: push_li_order_notifies(text, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.push_li_order_notifies(_status text, _raw jsonb) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    SET search_path TO 'public'
    AS $$
  -- venda (mesma regra do dashboard) OU pagamento na entrega ainda não pago, desde que não cancelado/devolvido
  SELECT public.li_status_is_sale(_status)
      OR (public.push_li_is_cod(_raw) AND _status IS NOT NULL
          AND _status !~* '(cancel|devolvid|chargeback|estorn|reembols|recusad|n[aã]o aprovad)')
$$;


--
-- Name: push_outbox_kick(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.push_outbox_kick() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM new_rows WHERE not_before <= now()) THEN
    PERFORM pg_notify('push_outbox', 'kick');
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'push_outbox_kick: %', SQLERRM;  -- o cron de 1 minuto envia
  RETURN NULL;
END
$$;


--
-- Name: push_short_name(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.push_short_name(_name text) RETURNS text
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $$
  -- "VICTOR HUGO FELIX SILVA" -> "Victor S." (tela de bloqueio mostra só o necessário)
  SELECT CASE
    WHEN n = '' THEN NULL
    WHEN position(' ' IN n) = 0 THEN initcap(n)
    ELSE initcap(split_part(n, ' ', 1)) || ' ' || upper(left(regexp_replace(n, '^.* ', ''), 1)) || '.'
  END
  FROM (SELECT regexp_replace(btrim(coalesce(_name, '')), '\s+', ' ', 'g') AS n) x
$$;


--
-- Name: recompute_coupon_usage(uuid, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.recompute_coupon_usage(p_integration_id uuid, p_code text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_first timestamptz; v_order text; v_total numeric; v_n integer;
BEGIN
  SELECT count(*), min(o.created_at_remote), (array_agg(o.order_number::text ORDER BY o.created_at_remote))[1],
         COALESCE(sum(COALESCE(public.try_numeric(o.totals_json->>'total'), 0)), 0)
    INTO v_n, v_first, v_order, v_total
  FROM public.li_orders o
  WHERE o.integration_id = p_integration_id AND COALESCE(o.status_id, 0) NOT IN (7, 8, 16, 1020)
    AND upper(btrim(o.raw_json->'cupom_desconto'->>'codigo')) = p_code;

  IF v_n > 0 THEN
    UPDATE public.generated_coupons
    SET used_at = COALESCE(v_first, used_at, now()), used_in_order_id = v_order, used_order_value = v_total
    WHERE integration_id = p_integration_id AND coupon_code = p_code;
  ELSE
    -- nenhum pedido válido: desfaz só o que veio de pedido (o uso informado pela loja continua)
    UPDATE public.generated_coupons SET used_at = NULL, used_in_order_id = NULL, used_order_value = NULL
    WHERE integration_id = p_integration_id AND coupon_code = p_code AND used_in_order_id IS NOT NULL;
  END IF;
END;
$$;


--
-- Name: refresh_abandonment_recovery(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refresh_abandonment_recovery() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE v_count integer := 0;
BEGIN
  -- 0) "recuperado" por pedido que depois foi cancelado/devolvido: desfaz e tira a conversão
  WITH undone AS (
    UPDATE public.li_abandonment_campaigns a
    SET flow_status = 'done', recovered_at = NULL, recovered_order_id = NULL, recovered_total = NULL, recovered_via = NULL
    FROM public.li_orders o
    WHERE a.flow_status = 'recovered' AND o.id = a.recovered_order_id
      AND COALESCE(o.status_id, 0) IN (7, 8, 16, 1020)
    RETURNING a.tenant_id, o.id AS order_id
  )
  DELETE FROM public.email_campaign_conversions c
  USING undone u
  WHERE c.tenant_id = u.tenant_id AND c.platform = 'loja_integrada' AND c.order_id = u.order_id AND c.attribution_type = 'recovery';

  -- 1) comprou DEPOIS do abandono (até 7 dias): recuperado.
  --    Os pedidos do período são lidos UMA vez (o JSON do pedido é grande) e só depois comparados com cada abandono.
  WITH ord AS MATERIALIZED (
    SELECT o.id, o.tenant_id, o.order_number, o.created_at_remote,
           lower(btrim(o.raw_json->'cliente'->>'email')) AS email,
           o.raw_json->'cliente'->>'id' AS client_id,
           public.br_phone_loose_key(o.raw_json->'cliente'->>'telefone_celular') AS k1,
           public.br_phone_loose_key(o.raw_json->'cliente'->>'telefone_principal') AS k2,
           COALESCE(public.try_numeric(o.totals_json->>'total'), 0) AS total
    FROM public.li_orders o
    WHERE o.created_at_remote >= now() - interval '30 days'
      AND COALESCE(o.status_id, 0) NOT IN (7, 8, 16, 1020)
  ), hit AS (
    SELECT a.id AS a_id, a.tenant_id, o.id AS order_id, o.order_number, o.created_at_remote AS ordered_at, o.email, o.total,
           (SELECT s.flow_campaign_id FROM public.abandonment_flow_sends s
             WHERE s.abandonment_id = a.id AND s.channel = 'email' AND s.status = 'sent' AND s.sent_at <= o.created_at_remote
             ORDER BY s.sent_at DESC LIMIT 1) AS flow_campaign_id,
           EXISTS (SELECT 1 FROM public.abandonment_flow_sends s
             WHERE s.abandonment_id = a.id AND s.status = 'sent' AND s.sent_at <= o.created_at_remote) AS ours
    FROM public.li_abandonment_campaigns a
    CROSS JOIN LATERAL (
      SELECT o.*
      FROM ord o
      WHERE o.tenant_id = a.tenant_id
        AND o.created_at_remote >= a.event_at
        AND o.created_at_remote <= a.event_at + interval '7 days'
        AND (
             (a.recipient_email IS NOT NULL AND o.email = lower(btrim(a.recipient_email)))
          OR (a.client_id IS NOT NULL AND o.client_id = a.client_id::text)
          OR (a.recipient_phone IS NOT NULL AND public.br_phone_loose_key(a.recipient_phone) IN (o.k1, o.k2))
        )
      ORDER BY o.created_at_remote
      LIMIT 1
    ) o
    WHERE a.flow_status IN ('open', 'done', 'expired') AND a.event_at IS NOT NULL
      AND a.event_at >= now() - interval '30 days'
      AND (a.recipient_email IS NOT NULL OR a.client_id IS NOT NULL OR a.recipient_phone IS NOT NULL)
  ), upd AS (
    UPDATE public.li_abandonment_campaigns a
    SET flow_status = 'recovered', recovered_at = h.ordered_at, recovered_order_id = h.order_id, recovered_total = h.total,
        recovered_via = CASE WHEN h.ours THEN 'ours' ELSE 'other' END, excluded_reason = NULL
    FROM hit h WHERE a.id = h.a_id
    RETURNING a.id
  ), conv AS (
    INSERT INTO public.email_campaign_conversions
      (tenant_id, campaign_id, platform, order_id, order_number, customer_email, order_total, ordered_at, attribution_type, touch_at)
    SELECT h.tenant_id, h.flow_campaign_id, 'loja_integrada', h.order_id, h.order_number, h.email, h.total, h.ordered_at, 'recovery', h.ordered_at
    FROM hit h WHERE h.ours AND h.flow_campaign_id IS NOT NULL
    ON CONFLICT (tenant_id, platform, order_id) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_count FROM upd;

  -- 2) JÁ TINHA comprado (N dias antes do abandono), tem pedido pago ainda não entregue (até 45 dias antes; volta ao
  --    site para acompanhar o pedido) ou comprou pelo Bling: sai do fluxo sem contar como recuperação.
  --    Comando separado de propósito: CTEs que alteram dados no mesmo comando não enxergam as mudanças umas das outras.
  WITH win AS (
    SELECT GREATEST(45, COALESCE(max(skip_recent_buyer_days), 0)) AS days FROM public.abandonment_flows
  ), ord AS MATERIALIZED (
    SELECT o.tenant_id, o.created_at_remote,
           lower(btrim(o.raw_json->'cliente'->>'email')) AS email,
           o.raw_json->'cliente'->>'id' AS client_id,
           public.br_phone_loose_key(o.raw_json->'cliente'->>'telefone_celular') AS k1,
           public.br_phone_loose_key(o.raw_json->'cliente'->>'telefone_principal') AS k2,
           (public.li_status_is_sale(o.status_name) AND COALESCE(o.status_name, '') !~* '(entregue|retirado)') AS awaiting_delivery
    FROM public.li_orders o, win
    WHERE o.created_at_remote >= now() - interval '30 days' - make_interval(days => win.days)
      AND COALESCE(o.status_id, 0) NOT IN (7, 8, 16, 1020)
  )
  UPDATE public.li_abandonment_campaigns a
  SET flow_status = 'excluded', excluded_reason = 'bought'
  FROM public.abandonment_flows f
  WHERE f.tenant_id = a.tenant_id AND f.kind = a.kind
    AND a.kind IN ('cart', 'browse')
    AND a.flow_status = 'open'
    AND f.skip_recent_buyer_days > 0
    AND a.event_at IS NOT NULL AND a.event_at >= now() - interval '30 days'
    AND (a.recipient_email IS NOT NULL OR a.client_id IS NOT NULL OR a.recipient_phone IS NOT NULL)
    AND (
      EXISTS (
        SELECT 1 FROM ord o
        WHERE o.tenant_id = a.tenant_id
          AND o.created_at_remote < a.event_at
          AND o.created_at_remote >= a.event_at - make_interval(days => GREATEST(45, f.skip_recent_buyer_days))
          AND (o.created_at_remote >= a.event_at - make_interval(days => f.skip_recent_buyer_days) OR o.awaiting_delivery)
          AND (
               (a.recipient_email IS NOT NULL AND o.email = lower(btrim(a.recipient_email)))
            OR (a.client_id IS NOT NULL AND o.client_id = a.client_id::text)
            OR (a.recipient_phone IS NOT NULL AND public.br_phone_loose_key(a.recipient_phone) IN (o.k1, o.k2))
          )
      )
      OR EXISTS (
        -- Bling guarda só a data (00:00): conta o dia do abandono e os N dias anteriores.
        -- O pedido do Bling vem sem e-mail/telefone (a API manda só contato.id): busca no cadastro do cliente.
        SELECT 1 FROM public.bling_orders b
        LEFT JOIN public.bling_customers c
          ON c.integration_id = b.integration_id AND c.bling_id = b.cliente_id
        WHERE b.tenant_id = a.tenant_id
          AND b.data_criacao > a.event_at - make_interval(days => f.skip_recent_buyer_days + 1)
          AND public.bling_status_is_sale(b.integration_id, b.situacao_id)
          AND NOT public.bling_order_is_li_copy(b.tenant_id, b.numero_loja)
          AND (
               (a.recipient_email IS NOT NULL
                AND lower(btrim(a.recipient_email)) IN (lower(btrim(b.cliente_email)), lower(btrim(c.email))))
            OR (a.recipient_phone IS NOT NULL
                AND public.br_phone_loose_key(a.recipient_phone) IN (
                      public.br_phone_loose_key(b.cliente_telefone),
                      public.br_phone_loose_key(c.celular),
                      public.br_phone_loose_key(c.telefone)))
          )
      )
    );

  RETURN v_count;
END;
$$;


--
-- Name: refresh_coupon_usage(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refresh_coupon_usage(p_tenant_id uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE n integer;
BEGIN
  IF NOT public.caller_has_tenant(p_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  WITH u AS (
    SELECT o.integration_id, upper(btrim(o.raw_json->'cupom_desconto'->>'codigo')) AS code,
           min(o.created_at_remote) AS first_at, (array_agg(o.order_number::text ORDER BY o.created_at_remote))[1] AS first_order,
           COALESCE(sum(COALESCE(public.try_numeric(o.totals_json->>'total'), 0)), 0) AS total
    FROM public.li_orders o
    WHERE o.tenant_id = p_tenant_id AND COALESCE(o.raw_json->'cupom_desconto'->>'codigo', '') <> '' AND COALESCE(o.status_id, 0) NOT IN (7, 8, 16, 1020)
    GROUP BY 1, 2
  )
  UPDATE public.generated_coupons g
  SET used_at = u.first_at, used_in_order_id = u.first_order, used_order_value = u.total
  FROM u
  WHERE g.tenant_id = p_tenant_id AND g.integration_id = u.integration_id AND g.coupon_code = u.code
    AND (g.used_in_order_id IS DISTINCT FROM u.first_order OR g.used_order_value IS DISTINCT FROM u.total OR g.used_at IS DISTINCT FROM u.first_at);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;


--
-- Name: refresh_email_campaign_attribution(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refresh_email_campaign_attribution(p_tenant_id uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_active uuid[];
  v_since timestamptz;
  v_inserted integer := 0;
BEGIN
  IF NOT public.caller_has_tenant(p_tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT array_agg(c.id),
         min(COALESCE(c.sent_at, c.started_at, c.created_at))
    INTO v_active, v_since
  FROM public.email_campaigns c
  WHERE c.tenant_id = p_tenant_id
    AND c.status::text IN ('sent', 'sending')
    AND COALESCE(c.sent_at, c.started_at, c.created_at) >= now() - ((c.attribution_window_days + 7) || ' days')::interval;

  IF v_active IS NULL THEN
    RETURN 0;
  END IF;

  DELETE FROM public.email_campaign_conversions
  WHERE tenant_id = p_tenant_id AND campaign_id = ANY (v_active) AND attribution_type <> 'recovery';

  WITH camp AS (
    SELECT c.id, c.attribution_window_days AS win,
           COALESCE(c.sent_at, c.started_at, c.created_at) AS start_at,
           public.utm_slug(c.internal_name) AS slug,
           ARRAY(SELECT upper(btrim(x)) FROM unnest(c.coupon_codes) x WHERE btrim(x) <> '') AS codes
    FROM public.email_campaigns c
    WHERE c.id = ANY (v_active)
  ),
  orders AS (
    SELECT tenant_id, 'loja_integrada'::text AS platform, id AS order_id, order_number,
           lower(btrim(raw_json->'cliente'->>'email')) AS email,
           COALESCE(public.try_numeric(totals_json->>'total'), 0) AS total,
           created_at_remote AS ordered_at,
           upper(btrim(raw_json->'cupom_desconto'->>'codigo')) AS coupon,
           NULLIF(lower(btrim(raw_json->>'utm_campaign')), '') AS utm
    FROM public.li_orders
    WHERE tenant_id = p_tenant_id AND created_at_remote >= v_since
      AND COALESCE(status_id, 0) NOT IN (7, 8, 16, 1020)
    UNION ALL
    SELECT tenant_id, 'bling', id, numero,
           lower(btrim(cliente_email)),
           COALESCE(valor_total, 0),
           data_criacao::timestamptz,
           NULL, NULL
    FROM public.bling_orders
    WHERE tenant_id = p_tenant_id AND data_criacao >= v_since
      AND COALESCE(situacao_nome, '') !~* 'cancel'
    UNION ALL
    SELECT tenant_id, 'nuvemshop', id, order_number,
           lower(btrim(raw_json->>'contact_email')),
           COALESCE(public.try_numeric(raw_json->>'total'), public.try_numeric(totals_json->>'total'), 0),
           created_at_remote,
           CASE WHEN jsonb_typeof(raw_json->'coupon') = 'array'
                THEN upper(btrim(raw_json->'coupon'->0->>'code')) END,
           NULL
    FROM public.nuvemshop_orders
    WHERE tenant_id = p_tenant_id AND created_at_remote >= v_since
      AND COALESCE(status, '') <> 'cancelled'
      AND COALESCE(payment_status, '') NOT IN ('refunded', 'voided')
  ),
  by_coupon AS (
    SELECT o.platform, o.order_id, o.order_number, o.email, o.total, o.ordered_at,
           c.id AS campaign_id, 1 AS prio, 'coupon'::text AS atype, c.start_at AS touch_at, o.coupon
    FROM orders o
    JOIN camp c ON o.coupon IS NOT NULL
               AND (o.coupon = ANY (c.codes)
                    OR EXISTS (SELECT 1 FROM public.email_campaign_coupons ec WHERE ec.campaign_id = c.id AND ec.code = o.coupon))
               AND o.ordered_at >= c.start_at
               AND o.ordered_at <= c.start_at + (c.win || ' days')::interval
  ),
  by_utm AS (
    SELECT o.platform, o.order_id, o.order_number, o.email, o.total, o.ordered_at,
           c.id AS campaign_id, 2 AS prio, 'utm'::text AS atype, c.start_at AS touch_at, NULL::text AS coupon
    FROM orders o
    JOIN camp c ON o.utm IS NOT NULL AND c.slug <> '' AND o.utm = c.slug
               AND o.ordered_at >= c.start_at
               AND o.ordered_at <= c.start_at + (c.win || ' days')::interval
  ),
  by_event AS (
    SELECT o.platform, o.order_id, o.order_number, o.email, o.total, o.ordered_at,
           e.campaign_id,
           CASE e.event_type WHEN 'click' THEN 3 ELSE 4 END AS prio,
           e.event_type AS atype,
           max(e.created_at) AS touch_at,
           NULL::text AS coupon
    FROM orders o
    JOIN public.email_events e
      ON e.tenant_id = p_tenant_id
     AND e.event_type IN ('click', 'open')
     AND e.campaign_id = ANY (v_active)
     AND lower(btrim(e.recipient_email)) = o.email
     AND e.created_at <= o.ordered_at
    JOIN camp c ON c.id = e.campaign_id
               AND e.created_at >= o.ordered_at - (c.win || ' days')::interval
    WHERE o.email IS NOT NULL AND o.email <> ''
    GROUP BY o.platform, o.order_id, o.order_number, o.email, o.total, o.ordered_at, e.campaign_id, e.event_type
  ),
  best AS (
    SELECT DISTINCT ON (platform, order_id) *
    FROM (SELECT * FROM by_coupon UNION ALL SELECT * FROM by_utm UNION ALL SELECT * FROM by_event) u
    ORDER BY platform, order_id, prio, touch_at DESC
  ),
  ins AS (
    INSERT INTO public.email_campaign_conversions
      (tenant_id, campaign_id, platform, order_id, order_number, customer_email, order_total,
       ordered_at, attribution_type, touch_at, coupon_code)
    SELECT p_tenant_id, campaign_id, platform, order_id, order_number, email, total,
           ordered_at, atype, touch_at, coupon
    FROM best
    ON CONFLICT (tenant_id, platform, order_id) DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_inserted FROM ins;

  UPDATE public.email_campaigns c
  SET unique_opens = s.opens,
      unique_clicks = s.clicks,
      attribution_refreshed_at = now()
  FROM (
    SELECT cc.id,
           count(DISTINCT lower(btrim(e.recipient_email))) FILTER (WHERE e.event_type = 'open')  AS opens,
           count(DISTINCT lower(btrim(e.recipient_email))) FILTER (WHERE e.event_type = 'click') AS clicks
    FROM public.email_campaigns cc
    LEFT JOIN public.email_events e ON e.campaign_id = cc.id AND e.event_type IN ('open', 'click')
    WHERE cc.id = ANY (v_active)
    GROUP BY cc.id
  ) s
  WHERE c.id = s.id;

  RETURN v_inserted;
END;
$$;


--
-- Name: refresh_newsletter_customers(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.refresh_newsletter_customers(p_integration_id uuid) RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH upd AS (
    UPDATE public.li_newsletter_subscribers n SET is_customer = true
    WHERE n.integration_id = p_integration_id AND NOT n.is_customer
      AND EXISTS (SELECT 1 FROM public.li_customers c WHERE c.tenant_id = n.tenant_id AND lower(btrim(c.email)) = n.email)
    RETURNING 1)
  SELECT count(*)::int FROM upd;
$$;


--
-- Name: release_abandonment(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.release_abandonment(p_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_rows int;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'nao autenticado' USING ERRCODE = '42501';
  END IF;
  UPDATE public.li_abandonment_campaigns
     SET released_at = now()
   WHERE id = p_id
     AND tenant_id = v_tenant
     AND flow_status = 'open'
     AND gone_at IS NULL
     AND released_at IS NULL
     AND (recipient_email IS NOT NULL OR recipient_phone IS NOT NULL);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows > 0;
END;
$$;


--
-- Name: release_bot_lock(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.release_bot_lock(_conversation_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  UPDATE public.conversations
  SET bot_locked_until = NULL
  WHERE id = _conversation_id;
END;
$$;


--
-- Name: release_bulk_campaign_lock(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.release_bulk_campaign_lock(_campaign_id uuid, _next_send_seconds integer) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  UPDATE public.bulk_campaigns
  SET processing_lock_until = NULL,
      next_send_at = now() + make_interval(secs => _next_send_seconds)
  WHERE id = _campaign_id;
END;
$$;


--
-- Name: release_whatsapp_send_slot(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.release_whatsapp_send_slot(p_instance text, p_kind text DEFAULT 'promo'::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: remove_profit_fixed_cost(uuid, uuid, date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.remove_profit_fixed_cost(_tenant_id uuid, _id uuid, _month date) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: remove_push_subscription(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.remove_push_subscription(_endpoint text) RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  WITH d AS (
    DELETE FROM public.push_subscriptions WHERE user_id = auth.uid() AND endpoint = _endpoint RETURNING 1
  )
  SELECT count(*)::integer FROM d
$$;


--
-- Name: replace_chatbot_flow(uuid, uuid, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.replace_chatbot_flow(p_flow_id uuid, p_tenant_id uuid, p_nodes jsonb, p_edges jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  n jsonb;
  e jsonb;
BEGIN
  IF p_flow_id IS NULL THEN
    RAISE EXCEPTION 'p_flow_id is required';
  END IF;
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'p_tenant_id is required';
  END IF;
  IF p_nodes IS NULL OR jsonb_typeof(p_nodes) <> 'array' THEN
    RAISE EXCEPTION 'p_nodes must be a JSON array';
  END IF;
  IF p_edges IS NULL OR jsonb_typeof(p_edges) <> 'array' THEN
    RAISE EXCEPTION 'p_edges must be a JSON array';
  END IF;

  -- Delete in FK-safe order: edges first, then nodes
  DELETE FROM public.chatbot_flow_edges WHERE flow_id = p_flow_id;
  DELETE FROM public.chatbot_flow_nodes WHERE flow_id = p_flow_id;

  -- Insert nodes first (edges reference them)
  IF jsonb_array_length(p_nodes) > 0 THEN
    FOR n IN SELECT jsonb_array_elements(p_nodes) LOOP
      INSERT INTO public.chatbot_flow_nodes (
        id, flow_id, tenant_id, node_type, label, config,
        position_x, position_y, is_entry
      )
      VALUES (
        (n->>'id')::uuid,
        p_flow_id,
        p_tenant_id,
        n->>'node_type',
        NULLIF(n->>'label', ''),
        COALESCE(n->'config', '{}'::jsonb),
        COALESCE((n->>'position_x')::float, 0),
        COALESCE((n->>'position_y')::float, 0),
        COALESCE((n->>'is_entry')::boolean, false)
      );
    END LOOP;
  END IF;

  -- Insert edges after nodes
  IF jsonb_array_length(p_edges) > 0 THEN
    FOR e IN SELECT jsonb_array_elements(p_edges) LOOP
      INSERT INTO public.chatbot_flow_edges (
        id, flow_id, tenant_id, source_node_id, target_node_id, condition
      )
      VALUES (
        (e->>'id')::uuid,
        p_flow_id,
        p_tenant_id,
        (e->>'source_node_id')::uuid,
        (e->>'target_node_id')::uuid,
        e->'condition'
      );
    END LOOP;
  END IF;
END;
$$;


--
-- Name: replace_instagram_flow_version(uuid, uuid, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.replace_instagram_flow_version(p_version_id uuid, p_tenant_id uuid, p_nodes jsonb, p_edges jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  n jsonb;
  e jsonb;
BEGIN
  IF p_version_id IS NULL THEN
    RAISE EXCEPTION 'p_version_id is required';
  END IF;
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'p_tenant_id is required';
  END IF;
  IF p_nodes IS NULL OR jsonb_typeof(p_nodes) <> 'array' THEN
    RAISE EXCEPTION 'p_nodes must be a JSON array';
  END IF;
  IF p_edges IS NULL OR jsonb_typeof(p_edges) <> 'array' THEN
    RAISE EXCEPTION 'p_edges must be a JSON array';
  END IF;

  -- Delete in FK-safe order
  DELETE FROM public.instagram_flow_edges WHERE version_id = p_version_id;
  DELETE FROM public.instagram_flow_nodes WHERE version_id = p_version_id;

  -- Insert nodes first
  IF jsonb_array_length(p_nodes) > 0 THEN
    FOR n IN SELECT jsonb_array_elements(p_nodes) LOOP
      INSERT INTO public.instagram_flow_nodes (
        id, tenant_id, version_id, node_type, label, config,
        position_x, position_y, is_entry
      )
      VALUES (
        (n->>'id')::uuid,
        p_tenant_id,
        p_version_id,
        n->>'node_type',
        NULLIF(n->>'label', ''),
        COALESCE(n->'config', '{}'::jsonb),
        COALESCE((n->>'position_x')::double precision, 0),
        COALESCE((n->>'position_y')::double precision, 0),
        COALESCE((n->>'is_entry')::boolean, false)
      );
    END LOOP;
  END IF;

  -- Insert edges after nodes
  IF jsonb_array_length(p_edges) > 0 THEN
    FOR e IN SELECT jsonb_array_elements(p_edges) LOOP
      INSERT INTO public.instagram_flow_edges (
        id, tenant_id, version_id, source_node_id, target_node_id,
        source_handle, label, condition
      )
      VALUES (
        (e->>'id')::uuid,
        p_tenant_id,
        p_version_id,
        (e->>'source_node_id')::uuid,
        (e->>'target_node_id')::uuid,
        NULLIF(e->>'source_handle', ''),
        NULLIF(e->>'label', ''),
        e->'condition'
      );
    END LOOP;
  END IF;
END;
$$;


--
-- Name: replace_member_permissions(uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.replace_member_permissions(p_team_member_id uuid, p_permissions jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  perm jsonb;
BEGIN
  IF p_team_member_id IS NULL THEN
    RAISE EXCEPTION 'p_team_member_id is required';
  END IF;
  IF p_permissions IS NULL OR jsonb_typeof(p_permissions) <> 'array' THEN
    RAISE EXCEPTION 'p_permissions must be a JSON array';
  END IF;

  DELETE FROM public.member_permissions WHERE team_member_id = p_team_member_id;

  IF jsonb_array_length(p_permissions) > 0 THEN
    FOR perm IN SELECT jsonb_array_elements(p_permissions) LOOP
      INSERT INTO public.member_permissions (
        team_member_id, permission, can_view, can_edit
      )
      VALUES (
        p_team_member_id,
        (perm->>'permission')::module_permission,
        COALESCE((perm->>'can_view')::boolean, false),
        COALESCE((perm->>'can_edit')::boolean, false)
      );
    END LOOP;
  END IF;
END;
$$;


--
-- Name: replace_order_notification_rules(uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.replace_order_notification_rules(p_config_id uuid, p_tenant_id uuid, p_rules jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  r jsonb;
  v_names text[];
BEGIN
  IF p_config_id IS NULL THEN RAISE EXCEPTION 'p_config_id is required'; END IF;
  IF p_tenant_id IS NULL THEN RAISE EXCEPTION 'p_tenant_id is required'; END IF;
  IF p_rules IS NULL OR jsonb_typeof(p_rules) <> 'array' THEN RAISE EXCEPTION 'p_rules must be a JSON array'; END IF;

  SELECT COALESCE(array_agg(x->>'status_name'), ARRAY[]::text[]) INTO v_names FROM jsonb_array_elements(p_rules) x;
  DELETE FROM public.order_notification_status_rules WHERE config_id = p_config_id AND NOT (status_name = ANY (v_names));

  FOR r IN SELECT jsonb_array_elements(p_rules) LOOP
    UPDATE public.order_notification_status_rules SET
      status_id = NULLIF((r->>'status_id'), '')::integer,
      is_enabled = COALESCE((r->>'is_enabled')::boolean, true),
      message_template = r->>'message_template',
      email_subject = NULLIF(r->>'email_subject', ''),
      email_body = NULLIF(r->>'email_body', ''),
      delay_minutes = COALESCE((r->>'delay_minutes')::integer, 0),
      followup_enabled = COALESCE((r->>'followup_enabled')::boolean, false),
      followup_delay_minutes = COALESCE((r->>'followup_delay_minutes')::integer, 0),
      followup_template = NULLIF(r->>'followup_template', ''),
      updated_at = now()
    WHERE config_id = p_config_id AND status_name = r->>'status_name';
    IF NOT FOUND THEN
      INSERT INTO public.order_notification_status_rules (
        config_id, tenant_id, status_name, status_id, is_enabled, message_template, email_subject, email_body, delay_minutes,
        followup_enabled, followup_delay_minutes, followup_template
      ) VALUES (
        p_config_id, p_tenant_id, r->>'status_name', NULLIF((r->>'status_id'), '')::integer, COALESCE((r->>'is_enabled')::boolean, true),
        r->>'message_template', NULLIF(r->>'email_subject', ''), NULLIF(r->>'email_body', ''), COALESCE((r->>'delay_minutes')::integer, 0),
        COALESCE((r->>'followup_enabled')::boolean, false), COALESCE((r->>'followup_delay_minutes')::integer, 0), NULLIF(r->>'followup_template', '')
      );
    END IF;
  END LOOP;
END;
$$;


--
-- Name: replace_reactivation_cycle_steps(uuid, uuid, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.replace_reactivation_cycle_steps(p_config_id uuid, p_tenant_id uuid, p_steps jsonb) RETURNS void
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  s jsonb;
  idx int := 1;
BEGIN
  IF p_config_id IS NULL THEN
    RAISE EXCEPTION 'p_config_id is required';
  END IF;
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'p_tenant_id is required';
  END IF;
  IF p_steps IS NULL OR jsonb_typeof(p_steps) <> 'array' THEN
    RAISE EXCEPTION 'p_steps must be a JSON array';
  END IF;

  DELETE FROM public.reactivation_cycle_steps WHERE config_id = p_config_id;

  IF jsonb_array_length(p_steps) > 0 THEN
    FOR s IN SELECT jsonb_array_elements(p_steps) LOOP
      INSERT INTO public.reactivation_cycle_steps (
        config_id, tenant_id, step_number, delay_days, message_template,
        is_active, use_custom_coupon, coupon_discount_percent, coupon_duration_days
      )
      VALUES (
        p_config_id,
        p_tenant_id,
        idx,
        COALESCE((s->>'delay_days')::integer, 7),
        COALESCE(s->>'message_template', ''),
        COALESCE((s->>'is_active')::boolean, true),
        COALESCE((s->>'use_custom_coupon')::boolean, false),
        NULLIF(s->>'coupon_discount_percent', '')::integer,
        NULLIF(s->>'coupon_duration_days', '')::integer
      );
      idx := idx + 1;
    END LOOP;
  END IF;
END;
$$;


--
-- Name: requeue_stuck_email_sends(interval); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.requeue_stuck_email_sends(p_older_than interval DEFAULT '00:03:00'::interval) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_requeued integer;
BEGIN
  IF NOT public.caller_is_trusted() THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  UPDATE public.email_send_queue
     SET status = CASE WHEN attempts >= 3 THEN 'failed' ELSE 'pending' END,
         error_message = CASE WHEN attempts >= 3 THEN 'Sem resposta do servidor de envio após 3 tentativas' ELSE error_message END,
         processed_at = CASE WHEN attempts >= 3 THEN now() ELSE processed_at END
   WHERE status = 'sending' AND claimed_at < now() - p_older_than;
  GET DIAGNOSTICS v_requeued = ROW_COUNT;
  RETURN v_requeued;
END;
$$;


--
-- Name: retry_dead_letter(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.retry_dead_letter(p_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  d public.dead_letter_queue%ROWTYPE;
  v_rows integer;
BEGIN
  SELECT * INTO d FROM public.dead_letter_queue WHERE id = p_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF NOT public.is_tenant_admin(auth.uid(), d.tenant_id) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF d.source_queue = 'outbound_queue' THEN
    UPDATE public.outbound_queue
       SET status = 'pending', attempts = 0, next_retry_at = now(), last_error = NULL
     WHERE id = d.source_item_id AND tenant_id = d.tenant_id;
  ELSIF d.source_queue = 'instagram_outbox' THEN
    UPDATE public.instagram_outbox
       SET status = 'pending', attempt_count = 0, send_after = now(), error_code = NULL, error_message = NULL
     WHERE id = d.source_item_id AND tenant_id = d.tenant_id;
  ELSE
    RETURN false;
  END IF;

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows = 0 THEN
    RETURN false;
  END IF;

  UPDATE public.dead_letter_queue SET status = 'retried', retried_at = now() WHERE id = p_id;
  RETURN true;
END;
$$;


--
-- Name: rfm_category_metrics(uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.rfm_category_metrics(p_integration_id uuid, p_window_start timestamp with time zone) RETURNS jsonb
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $_$
DECLARE
  v_type text;
  v_out jsonb;
BEGIN
  SELECT i.type INTO v_type FROM public.integrations i WHERE i.id = p_integration_id;
  IF v_type IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  IF v_type IN ('bling', 'bling_v3') THEN
    WITH o AS (
      SELECT bo.id, bo.cliente_id::text AS cid, bo.data_criacao AS at
      FROM public.bling_orders bo
      WHERE bo.integration_id = p_integration_id
        AND bo.cliente_id IS NOT NULL
        AND bo.data_criacao IS NOT NULL
        AND public.bling_status_is_sale(bo.integration_id, bo.situacao_id::bigint)
        AND NOT public.bling_order_is_li_copy(bo.tenant_id, bo.numero_loja)
    ), it AS (
      SELECT o.cid, o.id AS order_id, o.at,
             coalesce(nullif(btrim(p.categoria_nome), ''), nullif(btrim(pp.categoria_nome), '')) AS cat_name,
             coalesce(p.categoria_id, pp.categoria_id)::text AS cat_id,
             coalesce(i.valor_total, coalesce(i.valor_unitario, 0) * coalesce(i.quantidade, 1), 0)::numeric AS rev
      FROM o
      JOIN public.bling_order_items i ON i.order_id = o.id
      LEFT JOIN public.bling_products p ON p.integration_id = p_integration_id AND p.bling_id = i.produto_id
      LEFT JOIN public.bling_products pp ON pp.integration_id = p_integration_id AND pp.bling_id = p.produto_pai_id
    ), g AS (
      SELECT it.cid, min(it.cat_id) AS cat_id, it.cat_name,
             max(it.at) AS last_at,
             count(DISTINCT it.order_id)::int AS n_all,
             sum(it.rev) AS rev_all,
             count(DISTINCT it.order_id) FILTER (WHERE it.at >= p_window_start)::int AS n_win,
             coalesce(sum(it.rev) FILTER (WHERE it.at >= p_window_start), 0) AS rev_win
      FROM it
      GROUP BY it.cid, it.cat_name
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'customer_id', g.cid, 'category_id', g.cat_id, 'category_name', g.cat_name,
             'last_order_at', g.last_at, 'orders_all', g.n_all, 'revenue_all', g.rev_all,
             'orders_window', g.n_win, 'revenue_window', g.rev_win)), '[]'::jsonb)
      INTO v_out
    FROM g;
  ELSE
    WITH o AS (
      SELECT lo.id,
             coalesce(lo.customer_id::text,
                      CASE WHEN (lo.raw_json->'cliente'->>'id') ~ '^[0-9]+(\.[0-9]+)?$'
                           THEN 'li_' || round((lo.raw_json->'cliente'->>'id')::numeric)::text END) AS cid,
             lo.created_at_remote AS at
      FROM public.li_orders lo
      WHERE lo.integration_id = p_integration_id
        AND lo.created_at_remote IS NOT NULL
        AND public.li_status_is_sale(lo.status_name)
    ), it AS MATERIALIZED (
      SELECT o.cid, o.id AS order_id, o.at, i.loja_integrada_product_id AS pid,
             coalesce(i.price, 0) * coalesce(i.qty, 1) AS rev
      FROM o
      JOIN public.li_order_items i ON i.order_id = o.id
      WHERE o.cid IS NOT NULL
    ), prod AS MATERIALIZED (
      -- jsonb_to_record abre o raw_json do produto uma vez só (cada `raw_json->...` descompacta de novo)
      SELECT p.loja_integrada_product_id AS pid,
             substring(x.categorias->>0 FROM '([0-9]+)/?$') AS cat_id,
             substring(x.pai FROM '([0-9]+)/?$')::int AS parent_id
      FROM public.li_products p
      CROSS JOIN LATERAL jsonb_to_record(p.raw_json) AS x(categorias jsonb, pai text)
      WHERE p.integration_id = p_integration_id
        AND p.loja_integrada_product_id IN (SELECT DISTINCT it.pid FROM it)
    ), par AS MATERIALIZED (
      -- só os pais das variações sem categoria
      SELECT pp.loja_integrada_product_id AS pid, substring(y.categorias->>0 FROM '([0-9]+)/?$') AS cat_id
      FROM public.li_products pp
      CROSS JOIN LATERAL jsonb_to_record(pp.raw_json) AS y(categorias jsonb)
      WHERE pp.integration_id = p_integration_id
        AND pp.loja_integrada_product_id IN (SELECT pr.parent_id FROM prod pr WHERE pr.cat_id IS NULL AND pr.parent_id IS NOT NULL)
    ), prod_cat AS (
      SELECT pr.pid, coalesce(pr.cat_id, pa.cat_id) AS cat_id
      FROM prod pr LEFT JOIN par pa ON pa.pid = pr.parent_id
    ), g AS (
      SELECT it.cid, pc.cat_id,
             max(it.at) AS last_at,
             count(DISTINCT it.order_id)::int AS n_all,
             sum(it.rev) AS rev_all,
             count(DISTINCT it.order_id) FILTER (WHERE it.at >= p_window_start)::int AS n_win,
             coalesce(sum(it.rev) FILTER (WHERE it.at >= p_window_start), 0) AS rev_win
      FROM it
      LEFT JOIN prod_cat pc ON pc.pid = it.pid
      GROUP BY it.cid, pc.cat_id
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'customer_id', g.cid, 'category_id', g.cat_id, 'category_name', NULL,
             'last_order_at', g.last_at, 'orders_all', g.n_all, 'revenue_all', g.rev_all,
             'orders_window', g.n_win, 'revenue_window', g.rev_win)), '[]'::jsonb)
      INTO v_out
    FROM g;
  END IF;

  RETURN v_out;
END;
$_$;


--
-- Name: rfm_customer_metrics(uuid, timestamp with time zone, text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.rfm_customer_metrics(p_integration_id uuid, p_window_start timestamp with time zone, p_after text DEFAULT NULL::text, p_limit integer DEFAULT NULL::integer) RETURNS TABLE(customer_id text, customer_name text, customer_email text, customer_phone text, customer_doc text, first_order_at timestamp with time zone, second_order_at timestamp with time zone, last_order_at timestamp with time zone, orders_all integer, revenue_all numeric, orders_window integer, revenue_window numeric, coupon_orders_window integer, avg_interval_days numeric, stddev_interval_days numeric)
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public'
    AS $_$
DECLARE
  v_type text;
BEGIN
  SELECT i.type INTO v_type FROM public.integrations i WHERE i.id = p_integration_id;
  IF v_type IS NULL THEN
    RETURN;
  END IF;

  IF v_type IN ('bling', 'bling_v3') THEN
    RETURN QUERY
    WITH o AS (
      SELECT bo.id, bo.cliente_id::text AS cid, bo.data_criacao AS at, coalesce(bo.valor_total, 0)::numeric AS total
      FROM public.bling_orders bo
      WHERE bo.integration_id = p_integration_id
        AND bo.cliente_id IS NOT NULL
        AND bo.data_criacao IS NOT NULL
        AND public.bling_status_is_sale(bo.integration_id, bo.situacao_id::bigint)
        AND NOT public.bling_order_is_li_copy(bo.tenant_id, bo.numero_loja)
    ), d AS (
      SELECT o.*, first_value(o.at) OVER w AS first_c,
             extract(epoch FROM o.at - lag(o.at) OVER w) / 86400.0 AS gap
      FROM o
      WINDOW w AS (PARTITION BY o.cid ORDER BY o.at, o.id)
    ), agg AS (
      SELECT d.cid,
             min(d.at) AS first_at,
             min(d.at) FILTER (
               WHERE (d.at AT TIME ZONE 'America/Sao_Paulo')::date > (d.first_c AT TIME ZONE 'America/Sao_Paulo')::date
             ) AS second_at,
             max(d.at) AS last_at,
             count(*)::int AS n_all,
             sum(d.total) AS rev_all,
             count(*) FILTER (WHERE d.at >= p_window_start)::int AS n_win,
             coalesce(sum(d.total) FILTER (WHERE d.at >= p_window_start), 0) AS rev_win,
             avg(d.gap) AS avg_gap,
             CASE WHEN count(d.gap) > 1 THEN stddev_pop(d.gap) END AS sd_gap,
             (array_agg(d.id ORDER BY d.at DESC, d.id DESC))[1] AS last_id
      FROM d
      GROUP BY d.cid
    ), contact AS (
      SELECT a.*,
             coalesce(nullif(btrim(bc.nome), ''), nullif(btrim(lo.cliente_nome), '')) AS c_name,
             coalesce(nullif(btrim(bc.email), ''), nullif(btrim(lo.cliente_email), '')) AS c_email,
             coalesce(nullif(btrim(bc.celular), ''), nullif(btrim(bc.telefone), ''), nullif(btrim(lo.cliente_telefone), '')) AS c_phone,
             coalesce(nullif(btrim(bc.cpf_cnpj), ''), nullif(btrim(lo.cliente_cpf_cnpj), '')) AS c_doc
      FROM agg a
      JOIN public.bling_orders lo ON lo.id = a.last_id
      LEFT JOIN public.bling_customers bc ON bc.integration_id = p_integration_id AND bc.bling_id = a.cid::bigint
    )
    SELECT c.cid, c.c_name, c.c_email, c.c_phone, c.c_doc,
           c.first_at, c.second_at, c.last_at, c.n_all, c.rev_all, c.n_win, c.rev_win,
           NULL::int,
           c.avg_gap, c.sd_gap
    FROM contact c
    WHERE NOT public.rfm_is_generic_customer(c.c_name, c.c_doc, c.c_email, c.c_phone)
      AND (p_after IS NULL OR c.cid > p_after)
    ORDER BY c.cid
    LIMIT p_limit;
  ELSE
    RETURN QUERY
    WITH o AS (
      SELECT lo.id,
             coalesce(lo.customer_id::text,
                      CASE WHEN (lo.raw_json->'cliente'->>'id') ~ '^[0-9]+(\.[0-9]+)?$'
                           THEN 'li_' || round((lo.raw_json->'cliente'->>'id')::numeric)::text END) AS cid,
             lo.created_at_remote AS at,
             coalesce(nullif(lo.totals_json->>'total', '')::numeric, 0) AS total,
             -- só abre o raw_json dos pedidos da janela
             CASE WHEN lo.created_at_remote >= p_window_start
                  THEN coalesce(btrim(lo.raw_json->'cupom_desconto'->>'codigo'), '') <> '' END AS coupon
      FROM public.li_orders lo
      WHERE lo.integration_id = p_integration_id
        AND lo.created_at_remote IS NOT NULL
        AND public.li_status_is_sale(lo.status_name)
    ), d AS (
      SELECT o.*, first_value(o.at) OVER w AS first_c,
             extract(epoch FROM o.at - lag(o.at) OVER w) / 86400.0 AS gap
      FROM o
      WHERE o.cid IS NOT NULL
      WINDOW w AS (PARTITION BY o.cid ORDER BY o.at, o.id)
    ), agg AS (
      SELECT d.cid,
             min(d.at) AS first_at,
             min(d.at) FILTER (
               WHERE (d.at AT TIME ZONE 'America/Sao_Paulo')::date > (d.first_c AT TIME ZONE 'America/Sao_Paulo')::date
             ) AS second_at,
             max(d.at) AS last_at,
             count(*)::int AS n_all,
             sum(d.total) AS rev_all,
             count(*) FILTER (WHERE d.at >= p_window_start)::int AS n_win,
             coalesce(sum(d.total) FILTER (WHERE d.at >= p_window_start), 0) AS rev_win,
             count(*) FILTER (WHERE d.coupon)::int AS n_coupon,
             avg(d.gap) AS avg_gap,
             CASE WHEN count(d.gap) > 1 THEN stddev_pop(d.gap) END AS sd_gap,
             (array_agg(d.id ORDER BY d.at DESC, d.id DESC))[1] AS last_id
      FROM d
      GROUP BY d.cid
    ), page AS (
      SELECT a.* FROM agg a
      WHERE p_after IS NULL OR a.cid > p_after
      ORDER BY a.cid
      LIMIT p_limit
    )
    -- jsonb_to_record abre o raw_json uma vez só (cada `raw_json->...` descompactava o pedido de novo)
    SELECT a.cid,
           nullif(btrim(x.cliente->>'nome'), ''),
           nullif(btrim(x.cliente->>'email'), ''),
           coalesce(nullif(btrim(x.cliente->>'telefone_celular'), ''), nullif(btrim(x.cliente->>'telefone_principal'), '')),
           coalesce(nullif(btrim(x.cliente->>'cpf'), ''), nullif(btrim(x.cliente->>'cnpj'), '')),
           a.first_at, a.second_at, a.last_at, a.n_all, a.rev_all, a.n_win, a.rev_win, a.n_coupon,
           a.avg_gap, a.sd_gap
    FROM page a
    JOIN public.li_orders lo ON lo.id = a.last_id
    CROSS JOIN LATERAL jsonb_to_record(lo.raw_json) AS x(cliente jsonb)
    ORDER BY a.cid;
  END IF;
END;
$_$;


--
-- Name: rfm_is_generic_customer(text, text, text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.rfm_is_generic_customer(p_name text, p_doc text, p_email text, p_phone text) RETURNS boolean
    LANGUAGE sql IMMUTABLE PARALLEL SAFE
    AS $_$
  SELECT CASE
    WHEN nullif(btrim(coalesce(p_name, '')), '') IS NULL
      THEN nullif(regexp_replace(coalesce(p_doc, ''), '\D', '', 'g'), '') IS NULL
       AND nullif(btrim(coalesce(p_email, '')), '') IS NULL
       AND nullif(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), '') IS NULL
    ELSE lower(btrim(p_name)) ~ '(consumidor|cliente) *(final|balc[aã]o|padr[aã]o|avulso|gen[eé]rico|n[aã]o identificado|diversos?)'
      OR lower(btrim(p_name)) ~ '^(consumidor|cliente|balc[aã]o|venda (balc[aã]o|avulsa|loja)|n[aã]o identificado|sem cadastro|diversos?)$'
  END
$_$;


--
-- Name: rfm_profit_metrics(uuid, timestamp with time zone); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.rfm_profit_metrics(p_integration_id uuid, p_window_start timestamp with time zone) RETURNS jsonb
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    SET "TimeZone" TO 'America/Sao_Paulo'
    AS $_$
  WITH it AS (
    SELECT i.tenant_id FROM public.integrations i WHERE i.id = p_integration_id
  ), pl AS (
    SELECT l.source, l.order_id, l.profit, l.items_without_cost
    FROM it CROSS JOIN LATERAL public.profit_order_lines(it.tenant_id, p_window_start, now() + interval '1 day') l
  ), lines AS (
    SELECT coalesce(lo.customer_id::text,
                    CASE WHEN (lo.raw_json->'cliente'->>'id') ~ '^[0-9]+(\.[0-9]+)?$'
                         THEN 'li_' || round((lo.raw_json->'cliente'->>'id')::numeric)::text END) AS cid,
           pl.profit, pl.items_without_cost
    FROM pl JOIN public.li_orders lo ON lo.id = pl.order_id
    WHERE pl.source = 'li' AND lo.integration_id = p_integration_id
    UNION ALL
    SELECT bo.cliente_id::text, pl.profit, pl.items_without_cost
    FROM pl JOIN public.bling_orders bo ON bo.id = pl.order_id
    WHERE pl.source = 'bling' AND bo.integration_id = p_integration_id AND bo.cliente_id IS NOT NULL
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('customer_id', g.cid, 'profit', g.profit, 'missing', g.missing)), '[]'::jsonb)
  FROM (
    SELECT lines.cid, round(sum(lines.profit), 2) AS profit,
           (count(*) FILTER (WHERE lines.items_without_cost > 0))::int AS missing
    FROM lines WHERE lines.cid IS NOT NULL
    GROUP BY lines.cid
  ) g;
$_$;


--
-- Name: rfm_refresh_audience(uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.rfm_refresh_audience(p_audience_id uuid) RETURNS TABLE(member_count integer, total_revenue numeric)
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
DECLARE
  a public.rfm_audiences%ROWTYPE;
  r jsonb;
  v_names text[];
  v_count integer;
  v_rev numeric;
BEGIN
  SELECT * INTO a FROM public.rfm_audiences WHERE id = p_audience_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Audiencia nao encontrada'; END IF;
  r := COALESCE(a.rules, '{}'::jsonb);

  IF jsonb_typeof(r->'segment_names') = 'array' AND jsonb_array_length(r->'segment_names') > 0 THEN
    SELECT array_agg(x) INTO v_names FROM jsonb_array_elements_text(r->'segment_names') AS x;
  END IF;

  DELETE FROM public.rfm_audience_members WHERE audience_id = a.id;

  INSERT INTO public.rfm_audience_members (audience_id, snapshot_id, tenant_id)
  SELECT a.id, s.id, a.tenant_id
  FROM public.customer_rfm_snapshots s
  WHERE s.integration_id = a.integration_id
    AND s.reference_date = (SELECT max(x.reference_date) FROM public.customer_rfm_snapshots x WHERE x.integration_id = a.integration_id)
    AND (r->>'r_min' IS NULL OR s.r_score >= (r->>'r_min')::int)
    AND (r->>'r_max' IS NULL OR s.r_score <= (r->>'r_max')::int)
    AND (r->>'f_min' IS NULL OR s.f_score >= (r->>'f_min')::int)
    AND (r->>'f_max' IS NULL OR s.f_score <= (r->>'f_max')::int)
    AND (r->>'m_min' IS NULL OR s.m_score >= (r->>'m_min')::int)
    AND (r->>'m_max' IS NULL OR s.m_score <= (r->>'m_max')::int)
    AND (r->>'segment_name' IS NULL OR s.segment_name = r->>'segment_name')
    AND (v_names IS NULL OR s.segment_name = ANY (v_names))
    AND (r->>'priority_group' IS NULL OR s.priority_group = r->>'priority_group')
    AND (r->>'in_window' IS NULL OR s.in_window = (r->>'in_window')::boolean)
    AND (r->>'churn_risk' IS NULL OR s.churn_risk = r->>'churn_risk')
    AND (r->>'min_revenue' IS NULL OR s.revenue_total >= (r->>'min_revenue')::numeric)
    AND (r->>'max_revenue' IS NULL OR s.revenue_total <= (r->>'max_revenue')::numeric)
    AND (r->>'min_orders' IS NULL OR s.orders_count >= (r->>'min_orders')::int)
    AND (r->>'max_orders' IS NULL OR s.orders_count <= (r->>'max_orders')::int)
    AND (r->>'min_aov' IS NULL OR s.aov >= (r->>'min_aov')::numeric)
    AND (r->>'max_aov' IS NULL OR s.aov <= (r->>'max_aov')::numeric);

  SELECT count(*), COALESCE(sum(s.revenue_total), 0) INTO v_count, v_rev
  FROM public.rfm_audience_members m JOIN public.customer_rfm_snapshots s ON s.id = m.snapshot_id
  WHERE m.audience_id = a.id;

  UPDATE public.rfm_audiences
     SET member_count = v_count, total_revenue = v_rev, last_calculated_at = now()
   WHERE id = a.id;

  RETURN QUERY SELECT v_count, v_rev;
END;
$$;


--
-- Name: rollup_instagram_metrics(date); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.rollup_instagram_metrics(p_date date DEFAULT (CURRENT_DATE - 1)) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_start         TIMESTAMPTZ := p_date::TIMESTAMPTZ;
  v_end           TIMESTAMPTZ := (p_date + 1)::TIMESTAMPTZ;
  v_ch            RECORD;
  v_rolled        INT := 0;
  v_inbound       BIGINT;
  v_outbound      BIGINT;
  v_new_threads   BIGINT;
  v_priv_reply    BIGINT;
  v_flow_start    BIGINT;
  v_flow_complete BIGINT;
  v_handoff       BIGINT;
  v_comment_trg   BIGINT;
  v_story_reply   BIGINT;
  v_story_mention BIGINT;
  v_live_comment  BIGINT;
  v_ad_entry      BIGINT;
  v_ref_url       BIGINT;
  v_failures      BIGINT;
  v_emails        BIGINT;
  v_phones        BIGINT;
  v_cta           BIGINT;
BEGIN
  FOR v_ch IN
    SELECT id, tenant_id FROM instagram_channels WHERE status IN ('connected', 'expiring')
  LOOP
    -- messages: single JOIN scan (was two correlated subqueries re-running the same thread lookup)
    SELECT
      COUNT(*) FILTER (WHERE m.direction = 'inbound'),
      COUNT(*) FILTER (WHERE m.direction = 'outbound')
    INTO v_inbound, v_outbound
    FROM instagram_messages m
    JOIN instagram_threads t ON t.id = m.thread_id
    WHERE t.channel_id = v_ch.id
      AND m.created_at >= v_start AND m.created_at < v_end;

    SELECT COUNT(*) INTO v_new_threads
    FROM instagram_threads
    WHERE channel_id = v_ch.id AND created_at >= v_start AND created_at < v_end;

    -- events: single scan (was 9 separate scans with identical WHERE predicate)
    SELECT
      COUNT(*) FILTER (WHERE event_type = 'private_reply_sent'),
      COUNT(*) FILTER (WHERE event_type = 'flow_started'),
      COUNT(*) FILTER (WHERE event_type = 'flow_completed'),
      COUNT(*) FILTER (WHERE event_type = 'handoff_to_human'),
      COUNT(*) FILTER (WHERE event_type = 'comment_trigger'),
      COUNT(*) FILTER (WHERE event_type = 'story_reply_trigger'),
      COUNT(*) FILTER (WHERE event_type = 'story_mention_trigger'),
      COUNT(*) FILTER (WHERE event_type = 'live_comment_trigger'),
      COUNT(*) FILTER (WHERE event_type = 'ad_entry_trigger'),
      COUNT(*) FILTER (WHERE event_type = 'ref_url_entry')
    INTO
      v_priv_reply, v_flow_start, v_flow_complete, v_handoff,
      v_comment_trg, v_story_reply, v_story_mention, v_live_comment,
      v_ad_entry, v_ref_url
    FROM instagram_event_log
    WHERE channel_id = v_ch.id AND created_at >= v_start AND created_at < v_end;

    SELECT COUNT(*) INTO v_failures
    FROM instagram_outbox
    WHERE channel_id = v_ch.id AND status = 'dead'
      AND created_at >= v_start AND created_at < v_end;

    -- captures: single scan (was two separate subqueries)
    SELECT
      COUNT(*) FILTER (WHERE field_name = 'email'),
      COUNT(*) FILTER (WHERE field_name = 'phone')
    INTO v_emails, v_phones
    FROM instagram_data_collection_events
    WHERE channel_id = v_ch.id AND created_at >= v_start AND created_at < v_end;

    -- cta clicks: table has no channel_id — intentionally scoped to tenant
    SELECT COUNT(*) INTO v_cta
    FROM instagram_cta_link_clicks
    WHERE tenant_id = v_ch.tenant_id AND clicked_at >= v_start AND clicked_at < v_end;

    INSERT INTO instagram_metrics_daily (
      tenant_id, channel_id, metric_date,
      inbound_messages, outbound_messages, new_threads,
      private_replies_sent, flows_started, flows_completed,
      handoffs_to_human, comment_triggers, story_reply_triggers,
      story_mention_triggers, live_comment_triggers, ad_entry_triggers,
      ref_url_entries, send_failures, emails_captured, phones_captured,
      cta_clicks, updated_at
    ) VALUES (
      v_ch.tenant_id, v_ch.id, p_date,
      v_inbound, v_outbound, v_new_threads,
      v_priv_reply, v_flow_start, v_flow_complete,
      v_handoff, v_comment_trg, v_story_reply,
      v_story_mention, v_live_comment, v_ad_entry,
      v_ref_url, v_failures, v_emails, v_phones,
      v_cta, NOW()
    )
    ON CONFLICT (channel_id, metric_date) DO UPDATE SET
      inbound_messages       = EXCLUDED.inbound_messages,
      outbound_messages      = EXCLUDED.outbound_messages,
      new_threads            = EXCLUDED.new_threads,
      private_replies_sent   = EXCLUDED.private_replies_sent,
      flows_started          = EXCLUDED.flows_started,
      flows_completed        = EXCLUDED.flows_completed,
      handoffs_to_human      = EXCLUDED.handoffs_to_human,
      comment_triggers       = EXCLUDED.comment_triggers,
      story_reply_triggers   = EXCLUDED.story_reply_triggers,
      story_mention_triggers = EXCLUDED.story_mention_triggers,
      live_comment_triggers  = EXCLUDED.live_comment_triggers,
      ad_entry_triggers      = EXCLUDED.ad_entry_triggers,
      ref_url_entries        = EXCLUDED.ref_url_entries,
      send_failures          = EXCLUDED.send_failures,
      emails_captured        = EXCLUDED.emails_captured,
      phones_captured        = EXCLUDED.phones_captured,
      cta_clicks             = EXCLUDED.cta_clicks,
      updated_at             = EXCLUDED.updated_at;

    v_rolled := v_rolled + 1;
  END LOOP;

  RETURN jsonb_build_object('rolled_up', v_rolled, 'date', p_date);
END;
$$;


--
-- Name: save_profit_fixed_cost(uuid, date, text, text, numeric, boolean, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_profit_fixed_cost(_tenant_id uuid, _month date, _name text, _category text, _amount numeric, _recurring boolean, _id uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: save_profit_settings(uuid, jsonb, jsonb, jsonb); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_profit_settings(_tenant_id uuid, _settings jsonb, _payment_fees jsonb DEFAULT '[]'::jsonb, _shipping_costs jsonb DEFAULT '[]'::jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: save_push_subscription(text, text, text, text, boolean, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_push_subscription(_endpoint text, _p256dh text, _auth text, _user_agent text DEFAULT NULL::text, _notify_sales boolean DEFAULT NULL::boolean, _notify_attendance boolean DEFAULT NULL::boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: save_rfm_settings(uuid, integer, text, integer[], integer[], text, numeric[]); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.save_rfm_settings(p_integration_id uuid, p_window_months integer, p_recency_mode text, p_recency_custom integer[], p_frequency_custom integer[], p_monetary_mode text, p_monetary_custom numeric[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_tenant uuid;
  v_old public.rfm_settings%ROWTYPE;
  v_found boolean;
  v_changed boolean;
  i int;
BEGIN
  SELECT it.tenant_id INTO v_tenant FROM public.integrations it WHERE it.id = p_integration_id;
  IF v_tenant IS NULL OR NOT (public.caller_is_trusted() OR public.is_tenant_admin(auth.uid(), v_tenant)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF p_window_months IS NULL OR p_window_months NOT IN (12, 24, 36) THEN
    RAISE EXCEPTION 'Janela inválida: use 12, 24 ou 36 meses' USING ERRCODE = '22023';
  END IF;
  IF p_recency_mode IS NULL OR p_recency_mode NOT IN ('auto', 'rapido', 'medio', 'longo', 'custom') THEN
    RAISE EXCEPTION 'Modo de recência inválido' USING ERRCODE = '22023';
  END IF;
  IF p_monetary_mode IS NULL OR p_monetary_mode NOT IN ('auto', 'custom') THEN
    RAISE EXCEPTION 'Modo de valor inválido' USING ERRCODE = '22023';
  END IF;
  IF p_recency_mode = 'custom' AND p_recency_custom IS NULL THEN
    RAISE EXCEPTION 'Informe os 4 limites de recência' USING ERRCODE = '22023';
  END IF;
  IF p_monetary_mode = 'custom' AND p_monetary_custom IS NULL THEN
    RAISE EXCEPTION 'Informe os 4 limites de valor' USING ERRCODE = '22023';
  END IF;

  -- 4 valores, sem vazio, positivos e estritamente crescentes
  IF p_recency_custom IS NOT NULL THEN
    IF cardinality(p_recency_custom) <> 4 OR array_position(p_recency_custom, NULL) IS NOT NULL OR p_recency_custom[1] < 1 THEN
      RAISE EXCEPTION 'Recência: informe 4 números de dias maiores que zero' USING ERRCODE = '22023';
    END IF;
    FOR i IN 2..4 LOOP
      IF p_recency_custom[i] <= p_recency_custom[i - 1] THEN
        RAISE EXCEPTION 'Recência: cada limite tem de ser maior que o anterior' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;
  IF p_frequency_custom IS NOT NULL THEN
    -- nota 1 = abaixo do 1º limite; ele precisa ser 2 ou mais para a nota 1 querer dizer "1 pedido"
    IF cardinality(p_frequency_custom) <> 4 OR array_position(p_frequency_custom, NULL) IS NOT NULL OR p_frequency_custom[1] < 2 THEN
      RAISE EXCEPTION 'Frequência: informe 4 números de pedidos, o primeiro a partir de 2' USING ERRCODE = '22023';
    END IF;
    FOR i IN 2..4 LOOP
      IF p_frequency_custom[i] <= p_frequency_custom[i - 1] THEN
        RAISE EXCEPTION 'Frequência: cada limite tem de ser maior que o anterior' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;
  IF p_monetary_custom IS NOT NULL THEN
    IF cardinality(p_monetary_custom) <> 4 OR array_position(p_monetary_custom, NULL) IS NOT NULL OR p_monetary_custom[1] <= 0 THEN
      RAISE EXCEPTION 'Valor: informe 4 valores em reais maiores que zero' USING ERRCODE = '22023';
    END IF;
    FOR i IN 2..4 LOOP
      IF p_monetary_custom[i] <= p_monetary_custom[i - 1] THEN
        RAISE EXCEPTION 'Valor: cada limite tem de ser maior que o anterior' USING ERRCODE = '22023';
      END IF;
    END LOOP;
  END IF;

  SELECT * INTO v_old FROM public.rfm_settings rs WHERE rs.integration_id = p_integration_id FOR UPDATE;
  v_found := FOUND;

  IF NOT v_found THEN
    -- sem linha = régua padrão (24 meses, automática, faixas padrão)
    v_changed := p_window_months <> 24 OR p_recency_mode <> 'auto' OR p_monetary_mode <> 'auto'
              OR p_recency_custom IS NOT NULL OR p_frequency_custom IS NOT NULL OR p_monetary_custom IS NOT NULL;
    INSERT INTO public.rfm_settings (integration_id, tenant_id, window_months, recency_mode, recency_custom,
                                     frequency_custom, monetary_mode, monetary_custom, rules_version, updated_at, updated_by)
    VALUES (p_integration_id, v_tenant, p_window_months, p_recency_mode, p_recency_custom,
            p_frequency_custom, p_monetary_mode, p_monetary_custom, CASE WHEN v_changed THEN 3 ELSE 2 END, now(), auth.uid());
    RETURN;
  END IF;

  v_changed := v_old.window_months IS DISTINCT FROM p_window_months::smallint
            OR v_old.recency_mode IS DISTINCT FROM p_recency_mode
            OR v_old.recency_custom IS DISTINCT FROM p_recency_custom
            OR v_old.frequency_custom IS DISTINCT FROM p_frequency_custom
            OR v_old.monetary_mode IS DISTINCT FROM p_monetary_mode
            OR v_old.monetary_custom IS DISTINCT FROM p_monetary_custom;
  IF NOT v_changed THEN
    RETURN;
  END IF;

  UPDATE public.rfm_settings
     SET window_months = p_window_months, recency_mode = p_recency_mode, recency_custom = p_recency_custom,
         frequency_custom = p_frequency_custom, monetary_mode = p_monetary_mode, monetary_custom = p_monetary_custom,
         rules_version = rules_version + 1, updated_at = now(), updated_by = auth.uid()
   WHERE integration_id = p_integration_id;
END;
$$;


--
-- Name: schedule_bulk_campaigns(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.schedule_bulk_campaigns() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_base_url   TEXT := public.functions_base_url() || '/functions/v1/bulk-campaign-processor';
  v_headers    JSONB := public.get_internal_headers();
  v_now        TIMESTAMPTZ := NOW();
  v_campaign   RECORD;
  v_started    INT := 0;
  v_dow        INT;
  v_local_time TIME;
  v_window     JSONB;
  v_pending    BIGINT;
BEGIN
  FOR v_campaign IN
    SELECT id, status, scheduled_at, sending_schedule, timezone,
           next_send_at, processing_lock_until
    FROM bulk_campaigns
    WHERE status IN ('scheduled', 'processing')
      AND (next_send_at IS NULL OR next_send_at <= v_now)
      AND (processing_lock_until IS NULL OR processing_lock_until < v_now)
    ORDER BY created_at ASC
  LOOP
    IF v_campaign.status = 'scheduled' THEN
      IF v_campaign.scheduled_at IS NULL OR v_campaign.scheduled_at > v_now THEN
        CONTINUE;
      END IF;
      UPDATE bulk_campaigns
      SET status = 'processing', started_at = v_now
      WHERE id = v_campaign.id;
    END IF;

    IF v_campaign.sending_schedule IS NOT NULL
       AND v_campaign.sending_schedule <> 'null'::JSONB
       AND v_campaign.sending_schedule <> '{}'::JSONB THEN

      v_dow := EXTRACT(
        DOW FROM (v_now AT TIME ZONE COALESCE(v_campaign.timezone, 'America/Sao_Paulo'))
      )::INT;
      v_local_time := (v_now AT TIME ZONE COALESCE(v_campaign.timezone, 'America/Sao_Paulo'))::TIME;
      v_window := v_campaign.sending_schedule -> v_dow::TEXT;

      IF v_window IS NULL THEN CONTINUE; END IF;
      IF NOT (v_local_time >= (v_window->>'start')::TIME
              AND v_local_time < (v_window->>'end')::TIME) THEN CONTINUE; END IF;
    END IF;

    SELECT COUNT(*) INTO v_pending
    FROM campaign_contacts
    WHERE campaign_id = v_campaign.id AND status = 'pending';

    IF v_pending = 0 THEN CONTINUE; END IF;

    PERFORM net.http_post(
      url     := v_base_url,
      headers := v_headers,
      body    := jsonb_build_object('campaign_id', v_campaign.id),
      timeout_milliseconds := 90000
    );
    v_started := v_started + 1;
  END LOOP;

  RETURN jsonb_build_object('started', v_started);
END;
$$;


--
-- Name: schedule_email_campaigns(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.schedule_email_campaigns() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_base_url TEXT := public.functions_base_url() || '/functions/v1/email-campaign-send';
  v_headers  JSONB := public.get_internal_headers();
  v_now      TIMESTAMPTZ := NOW();
  v_campaign RECORD;
  v_triggered INT := 0;
BEGIN
  FOR v_campaign IN
    SELECT id
    FROM email_campaigns
    WHERE status = 'scheduled'
      AND scheduled_at <= v_now
    ORDER BY scheduled_at ASC
  LOOP
    PERFORM net.http_post(
      url     := v_base_url,
      headers := v_headers,
      body    := jsonb_build_object('campaign_id', v_campaign.id),
      timeout_milliseconds := 90000
    );
    v_triggered := v_triggered + 1;
  END LOOP;

  RETURN jsonb_build_object('triggered', v_triggered);
END;
$$;


--
-- Name: search_available_products(uuid, text[], text, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.search_available_products(p_tenant uuid, p_terms text[], p_mode text DEFAULT 'all'::text, p_limit integer DEFAULT 20) RETURNS TABLE(name text, price numeric, promotional_price numeric, stock integer)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  SELECT p.name, p.price, p.promotional_price, p.stock
  FROM public.li_products p
  LEFT JOIN public.li_products par
    ON par.tenant_id = p.tenant_id
   AND par.integration_id = p.integration_id
   AND ('/api/v1/produto/' || par.loja_integrada_product_id) = p.raw_json->>'pai'
  WHERE p.tenant_id = p_tenant AND p.active AND p.stock > 0
    AND coalesce((p.raw_json->>'bloqueado')::boolean, false) = false
    AND (
      (p.raw_json->>'pai' IS NULL)
      OR (par.id IS NOT NULL AND par.active AND coalesce((par.raw_json->>'bloqueado')::boolean, false) = false)
    )
    AND (
      coalesce(array_length(p_terms, 1), 0) = 0
      OR (p_mode = 'any' AND public.immutable_unaccent(lower(p.name)) LIKE ANY (
            ARRAY(SELECT '%' || public.immutable_unaccent(lower(t)) || '%' FROM unnest(p_terms) t)))
      OR (p_mode <> 'any' AND public.immutable_unaccent(lower(p.name)) LIKE ALL (
            ARRAY(SELECT '%' || public.immutable_unaccent(lower(t)) || '%' FROM unnest(p_terms) t)))
    )
  ORDER BY
    (SELECT count(*) FROM unnest(coalesce(p_terms, ARRAY[]::text[])) t
      WHERE public.immutable_unaccent(lower(p.name)) LIKE '%' || public.immutable_unaccent(lower(t)) || '%') DESC,
    p.stock DESC, p.name
  LIMIT greatest(1, least(coalesce(p_limit, 20), 50));
$$;


--
-- Name: search_knowledge_docs(uuid, text[], integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.search_knowledge_docs(p_tenant uuid, p_terms text[], p_limit integer DEFAULT 3) RETURNS TABLE(title text, category text, content text)
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $_$
  WITH q AS (
    SELECT to_tsquery('portuguese', string_agg(public.immutable_unaccent(lower(t)), ' | ')) AS tsq
    FROM unnest(p_terms) t
    WHERE t ~ '^[[:alnum:]]+$'
  )
  SELECT d.title, d.category, d.content
  FROM public.tenant_knowledge_docs d, q
  WHERE q.tsq IS NOT NULL AND d.tenant_id = p_tenant AND d.is_active AND d.fts @@ q.tsq
  ORDER BY ts_rank(d.fts, q.tsq) DESC
  LIMIT greatest(1, least(coalesce(p_limit, 3), 10));
$_$;


--
-- Name: send_push_test(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.send_push_test() RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: set_abandonment_flow_enabled_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_abandonment_flow_enabled_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.enabled AND (TG_OP = 'INSERT' OR NOT OLD.enabled) THEN
    NEW.enabled_at := now();
  ELSIF NOT NEW.enabled THEN
    NEW.enabled_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: set_active_tenant(uuid, uuid); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_active_tenant(_user_id uuid, _tenant_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NOT public.caller_is_user(_user_id) THEN
    RETURN false;
  END IF;
  -- Verify user has access to this tenant
  IF NOT EXISTS (
    SELECT 1 FROM public.tenants WHERE id = _tenant_id AND owner_id = _user_id
  ) AND NOT EXISTS (
    SELECT 1 FROM public.team_members WHERE tenant_id = _tenant_id AND user_id = _user_id
  ) THEN
    RETURN false;
  END IF;
  
  UPDATE public.profiles
  SET active_tenant_id = _tenant_id, updated_at = now()
  WHERE user_id = _user_id;
  
  RETURN true;
END;
$$;


--
-- Name: set_coupon_origin(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_coupon_origin() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.origin_type IS NULL THEN
    NEW.origin_type := CASE NEW.source
      WHEN 'cashback' THEN 'cashback' WHEN 'email' THEN 'email_campaign' WHEN 'manual' THEN 'manual'
      WHEN 'birthday' THEN 'birthday' WHEN 'reactivation' THEN 'reactivation' WHEN 'loyalty' THEN 'loyalty' ELSE 'imported' END;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: set_first_response_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.set_first_response_at() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.sender_type = 'agent' THEN
    UPDATE conversations
    SET first_response_at = NEW.created_at
    WHERE id = NEW.conversation_id
    AND first_response_at IS NULL;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: short_link_hit(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.short_link_hit(p_code text) RETURNS TABLE(url text, expired boolean)
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  UPDATE public.short_links s
     SET clicks = s.clicks + 1, last_click_at = now()
   WHERE s.code = p_code
  RETURNING CASE WHEN s.expires_at > now() THEN s.target_url ELSE COALESCE(s.fallback_url, s.target_url) END,
            s.expires_at <= now();
$$;


--
-- Name: store_cron_secret(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.store_cron_secret(_secret text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  DELETE FROM vault.secrets WHERE name = 'CRON_SECRET';
  PERFORM vault.create_secret(_secret, 'CRON_SECRET', 'Used by pg_cron jobs for internal auth');
END;
$$;


--
-- Name: trigger_rfm_calculations(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.trigger_rfm_calculations() RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_base_url TEXT := public.functions_base_url() || '/functions/v1/rfm-calculator';
  v_headers  JSONB := public.get_internal_headers();
  v_int      RECORD;
  v_count    INT := 0;
BEGIN
  FOR v_int IN
    SELECT id,
           CASE WHEN type IN ('bling', 'bling_v3') THEN 'bling' ELSE 'loja_integrada' END AS source_type
    FROM integrations
    WHERE type IN ('loja_integrada', 'bling', 'bling_v3')
      AND status = 'connected'
  LOOP
    PERFORM net.http_post(
      url     := v_base_url,
      headers := v_headers,
      body    := jsonb_build_object(
                   'integration_id', v_int.id,
                   'source_type',    v_int.source_type
                 ),
      timeout_milliseconds := 90000
    );
    v_count := v_count + 1;
  END LOOP;

  RETURN jsonb_build_object('dispatched', v_count);
END;
$$;


--
-- Name: try_acquire_bot_lock(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.try_acquire_bot_lock(_conversation_id uuid, _lock_seconds integer DEFAULT 30) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _acquired boolean;
BEGIN
  UPDATE public.conversations
  SET bot_locked_until = now() + (_lock_seconds || ' seconds')::interval
  WHERE id = _conversation_id
    AND (bot_locked_until IS NULL OR bot_locked_until < now())
  RETURNING true INTO _acquired;
  
  RETURN COALESCE(_acquired, false);
END;
$$;


--
-- Name: try_acquire_bulk_campaign_lock(uuid, integer); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.try_acquire_bulk_campaign_lock(_campaign_id uuid, _lock_seconds integer DEFAULT 90) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  _acquired boolean;
BEGIN
  UPDATE public.bulk_campaigns
  SET processing_lock_until = now() + make_interval(secs => _lock_seconds)
  WHERE id = _campaign_id
    AND status = 'processing'
    AND (processing_lock_until IS NULL OR processing_lock_until < now())
    AND (next_send_at IS NULL OR next_send_at <= now())
  RETURNING true INTO _acquired;

  RETURN COALESCE(_acquired, false);
END;
$$;


--
-- Name: try_numeric(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.try_numeric(p_text text) RETURNS numeric
    LANGUAGE sql IMMUTABLE
    SET search_path TO 'public'
    AS $_$
  SELECT CASE WHEN btrim(p_text) ~ '^-?[0-9]+(\.[0-9]+)?$' THEN btrim(p_text)::numeric END;
$_$;


--
-- Name: update_campaign_stats_on_event(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_campaign_stats_on_event() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  IF NEW.event_type = 'open' THEN
    UPDATE email_campaigns
    SET total_opened = total_opened + 1
    WHERE id = NEW.campaign_id;
  ELSIF NEW.event_type = 'click' THEN
    UPDATE email_campaigns
    SET total_clicked = total_clicked + 1
    WHERE id = NEW.campaign_id;
  END IF;
  RETURN NEW;
END;
$$;


--
-- Name: update_chatbot_flows_updated_at(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_chatbot_flows_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END;
$$;


--
-- Name: update_li_updated_at_column(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_li_updated_at_column() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;


--
-- Name: update_updated_at_column(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.update_updated_at_column() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;


--
-- Name: utm_slug(text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.utm_slug(p_name text) RETURNS text
    LANGUAGE sql IMMUTABLE
    AS $$
  SELECT left(btrim(regexp_replace(translate(lower(coalesce(p_name, '')),
    'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn'), '[^a-z0-9]+', '-', 'g'), '-'), 60)
$$;


--
-- Name: whatsapp_pace_on_reconnect(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.whatsapp_pace_on_reconnect() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: whatsapp_slot_block(text, text); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.whatsapp_slot_block(p_instance text, p_kind text DEFAULT 'promo'::text) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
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


--
-- Name: abandonment_flow_sends; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.abandonment_flow_sends (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    abandonment_id uuid NOT NULL,
    kind text NOT NULL,
    step_id text NOT NULL,
    channel text NOT NULL,
    status text NOT NULL,
    reason text,
    coupon_code text,
    flow_campaign_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    CONSTRAINT abandonment_flow_sends_channel_check CHECK ((channel = ANY (ARRAY['email'::text, 'whatsapp'::text]))),
    CONSTRAINT abandonment_flow_sends_kind_check CHECK ((kind = ANY (ARRAY['cart'::text, 'browse'::text, 'order'::text, 'welcome'::text]))),
    CONSTRAINT abandonment_flow_sends_status_check CHECK ((status = ANY (ARRAY['sending'::text, 'sent'::text, 'failed'::text, 'skipped'::text])))
);


--
-- Name: abandonment_flows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.abandonment_flows (
    tenant_id uuid NOT NULL,
    kind text NOT NULL,
    enabled boolean DEFAULT false NOT NULL,
    email_integration_id uuid,
    whatsapp_integration_id uuid,
    steps jsonb DEFAULT '[]'::jsonb NOT NULL,
    quiet_start time without time zone DEFAULT '21:00:00'::time without time zone NOT NULL,
    quiet_end time without time zone DEFAULT '08:00:00'::time without time zone NOT NULL,
    max_event_age_hours integer DEFAULT 96 NOT NULL,
    cooldown_days integer DEFAULT 3 NOT NULL,
    min_value numeric DEFAULT 0 NOT NULL,
    opt_out_native boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    enabled_at timestamp with time zone,
    skip_recent_buyer_days integer DEFAULT 7 NOT NULL,
    CONSTRAINT abandonment_flows_cooldown_days_check CHECK (((cooldown_days >= 0) AND (cooldown_days <= 60))),
    CONSTRAINT abandonment_flows_kind_check CHECK ((kind = ANY (ARRAY['cart'::text, 'browse'::text, 'order'::text, 'welcome'::text]))),
    CONSTRAINT abandonment_flows_max_event_age_hours_check CHECK (((max_event_age_hours >= 1) AND (max_event_age_hours <= 720))),
    CONSTRAINT abandonment_flows_skip_recent_buyer_days_check CHECK (((skip_recent_buyer_days >= 0) AND (skip_recent_buyer_days <= 60)))
);


--
-- Name: ai_agent_column_assignments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_agent_column_assignments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    agent_id uuid NOT NULL,
    column_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    priority integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ai_agents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_agents (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    description text,
    system_prompt text NOT NULL,
    welcome_message text,
    transfer_keywords text[] DEFAULT '{}'::text[],
    is_active boolean DEFAULT true NOT NULL,
    model text DEFAULT 'google/gemini-2.5-flash'::text NOT NULL,
    temperature numeric(3,2) DEFAULT 0.7,
    max_tokens integer DEFAULT 1024,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    data_access jsonb DEFAULT '{"orders": true, "coupons": true, "cashback": false, "products": false, "order_items": true, "smart_search": true, "order_tracking": true, "abandoned_carts": true, "customer_details": true, "products_catalog": false, "products_featured": false}'::jsonb,
    agent_transfer_rules jsonb DEFAULT '[]'::jsonb,
    interactive_buttons jsonb DEFAULT '[]'::jsonb,
    human_transfer_column_id uuid,
    inactivity_enabled boolean DEFAULT false,
    inactivity_timeout_minutes integer,
    inactivity_target_column_id uuid,
    inactivity_message text DEFAULT 'Por inatividade estamos finalizando a conversa. Fique à vontade para mandar uma nova mensagem quando precisar!'::text,
    keyword_action_rules jsonb DEFAULT '[]'::jsonb,
    message_buffer_enabled boolean DEFAULT false,
    message_buffer_delay_seconds integer DEFAULT 10,
    store_integration_id uuid,
    order_verification_enabled boolean DEFAULT false,
    order_verification_mode text DEFAULT 'sequential'::text,
    order_verification_messages jsonb DEFAULT '{"ask_cpf": "Agora preciso dos *3 primeiros dígitos do CPF* cadastrado no pedido para confirmar sua identidade.", "ask_both": "Para consultar seu pedido, por favor informe:\n\n1️⃣ *Número do pedido*\n2️⃣ *3 primeiros dígitos do CPF* cadastrado", "cpf_wrong": "❌ CPF incorreto. Por favor, tente novamente.\n\n_(Tentativa {attempts}/3)_", "after_verified": "Posso ajudar com mais alguma coisa sobre este pedido?", "order_verified": "✅ *Pedido encontrado!*\n\n{order_details}", "order_not_found": "❌ Não encontrei o pedido *#{order_number}* em nosso sistema.\n\nPor favor, verifique o número e tente novamente.", "ask_order_number": "Por favor, informe o *número do pedido* para que eu possa consultar.", "cpf_max_attempts": "⚠️ Você excedeu o número máximo de tentativas.\n\nVou transferir você para um de nossos atendentes que poderá ajudá-lo."}'::jsonb,
    order_details_template text DEFAULT '📦 *Pedido #{numero}*
📅 Data: {data_criacao}
👤 Cliente: {cliente_nome}
📊 Status: {situacao_nome}
💰 Total: R$ {valor_total}
🚚 Rastreio: {codigo_rastreio}

🛒 *Itens:*
{order_items}'::text,
    order_not_found_column_id uuid,
    cpf_max_attempts_column_id uuid,
    after_verified_column_id uuid,
    verification_type text DEFAULT 'order'::text,
    tracking_link_base text,
    agent_type text DEFAULT 'chatbot'::text NOT NULL,
    ai_provider text,
    flow_id uuid
);


--
-- Name: ai_assistant_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_assistant_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    system_prompt text,
    welcome_message text DEFAULT 'Olá! Sou o assistente virtual. Como posso ajudá-lo?'::text,
    transfer_keywords text[] DEFAULT ARRAY['atendente'::text, 'humano'::text, 'pessoa'::text, 'falar com alguém'::text],
    business_hours jsonb DEFAULT '{"enabled": false}'::jsonb,
    out_of_hours_message text DEFAULT 'Estamos fora do horário de atendimento. Retornaremos em breve!'::text,
    max_context_messages integer DEFAULT 10,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    default_ai_agent_id uuid,
    inactivity_timeout_minutes integer,
    inactivity_message text DEFAULT 'Encerrando o atendimento por inatividade. Quando precisar, é só chamar novamente!'::text,
    auto_close_enabled boolean DEFAULT false NOT NULL,
    auto_close_minutes integer DEFAULT 120 NOT NULL,
    auto_close_message text DEFAULT 'Como não tivemos mais contato, estamos encerrando o seu atendimento. Caso precise de alguma ajuda, fique à vontade para entrar em contato novamente!'::text NOT NULL,
    automation_auto_close_enabled boolean DEFAULT true,
    automation_auto_close_minutes integer DEFAULT 120,
    automation_auto_close_message text DEFAULT 'Como não tivemos mais contato estamos encerrando o seu atendimento, caso precise de alguma ajuda fique a vontade para entrar em contato novamente.'::text
);


--
-- Name: ai_provider_health; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_provider_health (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    provider text NOT NULL,
    status text DEFAULT 'unknown'::text NOT NULL,
    last_error_code text,
    last_error_message text,
    last_check_at timestamp with time zone,
    last_success_at timestamp with time zone,
    consecutive_failures integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ai_provider_health_provider_check CHECK ((provider = ANY (ARRAY['openai'::text, 'google'::text, 'lovable'::text]))),
    CONSTRAINT ai_provider_health_status_check CHECK ((status = ANY (ARRAY['healthy'::text, 'degraded'::text, 'error'::text, 'unknown'::text])))
);


--
-- Name: ai_usage_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ai_usage_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    provider text DEFAULT 'lovable'::text NOT NULL,
    model text NOT NULL,
    tokens_input integer DEFAULT 0,
    tokens_output integer DEFAULT 0,
    tokens_total integer GENERATED ALWAYS AS ((tokens_input + tokens_output)) STORED,
    agent_id uuid,
    conversation_id uuid,
    response_time_ms integer,
    status text DEFAULT 'success'::text NOT NULL,
    error_message text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: auto_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.auto_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    message_type text NOT NULL,
    content text NOT NULL,
    is_active boolean DEFAULT true,
    delay_seconds integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: birthday_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.birthday_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    name text DEFAULT 'Aniversariantes'::text NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    coupon_discount_percent numeric DEFAULT 10 NOT NULL,
    coupon_duration_days integer DEFAULT 30 NOT NULL,
    whatsapp_integration_id uuid,
    email_enabled boolean DEFAULT false,
    email_integration_id uuid,
    email_subject text DEFAULT 'Feliz Aniversário! 🎂'::text,
    email_body text,
    message_template text DEFAULT 'Olá {nome}! 🎂🎉 Feliz aniversário! Para comemorar, preparamos um cupom especial de {desconto}% de desconto para você! Use o código *{cupom}* e aproveite. Válido por {validade} dias!'::text NOT NULL,
    tokens_per_execution integer DEFAULT 3 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    coupon_type text DEFAULT 'porcentagem'::text NOT NULL,
    coupon_fixed_value numeric,
    max_discount_value numeric,
    min_order_value numeric,
    cumulative boolean DEFAULT false NOT NULL,
    personal_coupon boolean DEFAULT true NOT NULL,
    whatsapp_buyers_months integer DEFAULT 24,
    CONSTRAINT birthday_configs_coupon_type_check CHECK ((coupon_type = ANY (ARRAY['porcentagem'::text, 'fixo'::text, 'frete_gratis'::text]))),
    CONSTRAINT birthday_configs_values_check CHECK ((((coupon_type <> 'fixo'::text) OR (COALESCE(coupon_fixed_value, (0)::numeric) > (0)::numeric)) AND (COALESCE(max_discount_value, (0)::numeric) >= (0)::numeric) AND (COALESCE(min_order_value, (0)::numeric) >= (0)::numeric))),
    CONSTRAINT birthday_configs_whatsapp_buyers_months_check CHECK (((whatsapp_buyers_months IS NULL) OR ((whatsapp_buyers_months >= 1) AND (whatsapp_buyers_months <= 120))))
);


--
-- Name: birthday_executions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.birthday_executions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    config_id uuid,
    customer_name text,
    customer_phone text,
    customer_email text,
    customer_source text,
    coupon_code text,
    action_type text DEFAULT 'birthday_message'::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    error_message text,
    tokens_used integer,
    metadata jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    person_key text,
    run_day date
);


--
-- Name: bling_code_mappings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bling_code_mappings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    mapping_type text NOT NULL,
    original_code text NOT NULL,
    display_name text NOT NULL,
    color text,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT bling_code_mappings_mapping_type_check CHECK ((mapping_type = ANY (ARRAY['order_status'::text, 'payment_method'::text])))
);


--
-- Name: bling_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bling_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    created_by_user_id uuid,
    access_token text NOT NULL,
    refresh_token text NOT NULL,
    token_expires_at timestamp with time zone NOT NULL,
    refresh_expires_at timestamp with time zone,
    scopes text[],
    status text DEFAULT 'connected'::text,
    bling_user_id text,
    bling_user_name text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    bling_company_id text,
    access_token_encrypted text,
    refresh_token_encrypted text
);


--
-- Name: bling_customers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bling_customers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    bling_id bigint NOT NULL,
    nome text NOT NULL,
    fantasia text,
    tipo_pessoa text,
    cpf_cnpj text,
    ie text,
    email text,
    telefone text,
    celular text,
    endereco jsonb,
    situacao text,
    data_inclusao timestamp with time zone,
    raw_data jsonb,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    synced_at timestamp with time zone DEFAULT now(),
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    data_nascimento date,
    sexo text,
    naturalidade text,
    rg text,
    orgao_emissor text
);

ALTER TABLE ONLY public.bling_customers REPLICA IDENTITY FULL;


--
-- Name: bling_formas_pagamento; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bling_formas_pagamento (
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    forma_id bigint NOT NULL,
    descricao text NOT NULL,
    tipo_pagamento integer,
    situacao integer,
    taxa_aliquota numeric(8,4) DEFAULT 0 NOT NULL,
    taxa_valor numeric(12,2) DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: bling_order_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bling_order_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_id uuid NOT NULL,
    bling_id bigint,
    produto_id bigint,
    produto_nome text,
    sku text,
    quantidade numeric(12,4),
    valor_unitario numeric(12,2),
    valor_total numeric(12,2),
    desconto numeric(12,2),
    tenant_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    unidade text,
    aliquota_ipi numeric DEFAULT 0,
    descricao_detalhada text,
    comissao_base numeric DEFAULT 0,
    comissao_aliquota numeric DEFAULT 0,
    comissao_valor numeric DEFAULT 0,
    natureza_operacao_id bigint,
    raw_data jsonb,
    preco_custo numeric DEFAULT 0
);


--
-- Name: bling_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bling_orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    bling_id bigint NOT NULL,
    numero text NOT NULL,
    data_criacao timestamp with time zone,
    data_modificacao timestamp with time zone,
    situacao_id integer,
    situacao_nome text,
    cliente_id bigint,
    cliente_nome text,
    cliente_cpf_cnpj text,
    cliente_email text,
    cliente_telefone text,
    valor_total numeric(12,2),
    valor_desconto numeric(12,2),
    valor_frete numeric(12,2),
    valor_produtos numeric(12,2),
    forma_pagamento text,
    forma_envio text,
    observacoes text,
    observacoes_internas text,
    endereco_entrega jsonb,
    loja_id bigint,
    loja_nome text,
    raw_data jsonb,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    synced_at timestamp with time zone DEFAULT now(),
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    numero_loja text,
    data_saida timestamp with time zone,
    data_prevista timestamp with time zone,
    outras_despesas numeric DEFAULT 0,
    numero_pedido_compra text,
    categoria_id bigint,
    nota_fiscal_id bigint,
    total_icms numeric DEFAULT 0,
    total_ipi numeric DEFAULT 0,
    vendedor_id bigint,
    intermediador_cnpj text,
    intermediador_nome_usuario text,
    taxa_comissao numeric DEFAULT 0,
    custo_frete numeric DEFAULT 0,
    valor_base numeric DEFAULT 0,
    frete_por_conta integer,
    quantidade_volumes integer,
    peso_bruto numeric,
    prazo_entrega integer,
    transportador_id bigint,
    transportador_nome text,
    etiqueta jsonb,
    volumes jsonb,
    parcelas jsonb
);

ALTER TABLE ONLY public.bling_orders REPLICA IDENTITY FULL;


--
-- Name: bling_products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bling_products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    bling_id bigint NOT NULL,
    nome text NOT NULL,
    codigo text,
    preco numeric(12,2),
    preco_custo numeric(12,2),
    estoque_atual numeric(12,4),
    estoque_minimo numeric(12,4),
    tipo text,
    situacao text,
    formato text,
    descricao_curta text,
    descricao_completa text,
    unidade text,
    peso_liquido numeric(12,4),
    peso_bruto numeric(12,4),
    gtin text,
    imagem_url text,
    categoria_id bigint,
    categoria_nome text,
    raw_data jsonb,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    synced_at timestamp with time zone DEFAULT now(),
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    altura numeric,
    largura numeric,
    profundidade numeric,
    fornecedor_id integer,
    fornecedor_nome text,
    fornecedor_codigo text,
    marca text,
    imagens jsonb,
    variacoes jsonb,
    produto_pai_id bigint,
    ncm text,
    cest text,
    origem integer,
    tributacao jsonb,
    estoque_depositos jsonb,
    condicao integer,
    frete_gratis boolean DEFAULT false,
    producao_propria boolean DEFAULT false,
    observacoes text,
    localizacao text,
    cross_docking integer,
    garantia integer,
    volumes_por_produto integer,
    gtin_embalagem text,
    campos_customizados jsonb,
    data_validade date,
    classe_fiscal text,
    sob_encomenda boolean DEFAULT false,
    ean text,
    dados_nfe jsonb
);

ALTER TABLE ONLY public.bling_products REPLICA IDENTITY FULL;


--
-- Name: bling_situacoes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bling_situacoes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    situacao_id integer NOT NULL,
    nome text NOT NULL,
    id_herdado integer,
    cor text,
    modulo_id integer NOT NULL,
    modulo_nome text,
    synced_at timestamp with time zone DEFAULT now(),
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: bling_sync_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bling_sync_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    sync_log_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    job_type text NOT NULL,
    status text DEFAULT 'pending'::text,
    current_page integer DEFAULT 0,
    total_count integer DEFAULT 0,
    processed_count integer DEFAULT 0,
    saved_count integer DEFAULT 0,
    error_message text,
    retry_count integer DEFAULT 0,
    max_retries integer DEFAULT 3,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    resume_page integer DEFAULT 1 NOT NULL,
    max_pages_per_run integer DEFAULT 3 NOT NULL,
    last_heartbeat_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    locked_at timestamp with time zone,
    locked_by text
);

ALTER TABLE ONLY public.bling_sync_jobs REPLICA IDENTITY FULL;


--
-- Name: bling_sync_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bling_sync_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    sync_type text NOT NULL,
    status text DEFAULT 'pending'::text,
    records_synced integer DEFAULT 0,
    error_message text,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: bling_webhook_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bling_webhook_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_key text NOT NULL,
    tenant_id uuid,
    company_id text NOT NULL,
    resource text NOT NULL,
    action text NOT NULL,
    payload jsonb NOT NULL,
    received_at timestamp with time zone DEFAULT now(),
    processed_at timestamp with time zone,
    status text DEFAULT 'received'::text,
    error text
);


--
-- Name: bulk_campaigns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.bulk_campaigns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    message_template text NOT NULL,
    whatsapp_integration_id uuid,
    delay_seconds integer DEFAULT 10 NOT NULL,
    scheduled_at timestamp with time zone,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    total_contacts integer DEFAULT 0 NOT NULL,
    sent_count integer DEFAULT 0 NOT NULL,
    delivered_count integer DEFAULT 0 NOT NULL,
    read_count integer DEFAULT 0 NOT NULL,
    failed_count integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    tokens_per_message integer DEFAULT 2 NOT NULL,
    total_tokens_used integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    media_url text,
    media_type text DEFAULT 'text'::text,
    delay_max_seconds integer DEFAULT 360,
    timezone text DEFAULT 'America/Sao_Paulo'::text,
    sending_schedule jsonb,
    next_send_at timestamp with time zone,
    processing_lock_until timestamp with time zone,
    ab_test_id uuid,
    ab_variant text,
    pause_reason text,
    reply_message text,
    replied_count integer DEFAULT 0 NOT NULL,
    daily_limit integer,
    daily_limit_step integer DEFAULT 0 NOT NULL,
    whatsapp_integration_ids uuid[],
    last_integration_id uuid,
    message_variants text[] DEFAULT '{}'::text[] NOT NULL,
    reply_delay_min_seconds integer DEFAULT 30 NOT NULL,
    reply_delay_max_seconds integer DEFAULT 90 NOT NULL,
    CONSTRAINT bulk_campaigns_daily_limit_check CHECK (((daily_limit IS NULL) OR (daily_limit > 0))),
    CONSTRAINT bulk_campaigns_daily_limit_step_check CHECK ((daily_limit_step >= 0)),
    CONSTRAINT bulk_campaigns_reply_delay_max_seconds_check CHECK (((reply_delay_max_seconds >= 0) AND (reply_delay_max_seconds <= 120))),
    CONSTRAINT bulk_campaigns_reply_delay_min_seconds_check CHECK (((reply_delay_min_seconds >= 0) AND (reply_delay_min_seconds <= 120)))
);


--
-- Name: business_hours; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.business_hours (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    day_of_week integer NOT NULL,
    start_time time without time zone DEFAULT '09:00:00'::time without time zone NOT NULL,
    end_time time without time zone DEFAULT '18:00:00'::time without time zone NOT NULL,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT business_hours_day_of_week_check CHECK (((day_of_week >= 0) AND (day_of_week <= 6)))
);


--
-- Name: campaign_contacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.campaign_contacts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    campaign_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    name text,
    phone text NOT NULL,
    variables jsonb DEFAULT '{}'::jsonb,
    status text DEFAULT 'pending'::text NOT NULL,
    error_message text,
    sent_at timestamp with time zone,
    delivered_at timestamp with time zone,
    read_at timestamp with time zone,
    whatsapp_message_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    replied_at timestamp with time zone,
    reply_status text,
    sent_integration_id uuid,
    reply_integration_id uuid,
    reply_phone text,
    reply_conversation_id uuid,
    reply_claimed_at timestamp with time zone,
    retry_after timestamp with time zone,
    CONSTRAINT campaign_contacts_reply_status_check CHECK ((reply_status = ANY (ARRAY['sending'::text, 'sent'::text, 'failed'::text, 'declined'::text, 'scheduled'::text])))
);


--
-- Name: cashback_balances; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cashback_balances (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    balance numeric(10,2) DEFAULT 0 NOT NULL,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: cashback_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cashback_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_name text NOT NULL,
    discount_percentage numeric DEFAULT 5 NOT NULL,
    coupon_duration_days integer DEFAULT 7 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    min_purchase_value numeric,
    max_discount_value numeric,
    trigger_statuses text[] DEFAULT '{}'::text[],
    webhook_url text,
    send_via_whatsapp boolean DEFAULT true,
    whatsapp_integration_id uuid,
    message_template text DEFAULT 'Olá {{cliente_nome}}! 🎉 Obrigado pela sua compra! Use o cupom {{cupom}} e ganhe {{valor_cupom}} de desconto na próxima compra. Válido até {{validade}}.'::text,
    name text DEFAULT 'Cashback'::text NOT NULL,
    send_via_email boolean DEFAULT false,
    email_integration_id uuid,
    email_subject text,
    email_body_text text,
    email_body_html text,
    reminder_1_enabled boolean DEFAULT false,
    reminder_1_days_before integer DEFAULT 7,
    reminder_1_message text DEFAULT 'Olá {{cliente_nome}}! ⏰ Seu cupom {{cupom}} de {{valor_cupom}} de desconto expira em {{dias_restantes}} dias! Não perca essa oportunidade. Válido até {{validade}}.'::text,
    reminder_2_enabled boolean DEFAULT false,
    reminder_2_days_before integer DEFAULT 3,
    reminder_2_message text DEFAULT 'Olá {{cliente_nome}}! 🚨 Última chance! Seu cupom {{cupom}} expira em {{dias_restantes}} dias. Use agora e garanta {{valor_cupom}} de desconto!'::text,
    tenant_id uuid,
    integration_id uuid,
    release_delay_days integer DEFAULT 0 NOT NULL,
    max_cart_percent numeric,
    min_order_mode text DEFAULT 'none'::text NOT NULL,
    min_order_value numeric,
    min_credit_value numeric DEFAULT 0 NOT NULL,
    base_excludes_shipping boolean DEFAULT true NOT NULL,
    personal_coupon boolean DEFAULT true NOT NULL,
    cumulative boolean DEFAULT true NOT NULL,
    cancel_on_refund boolean DEFAULT true NOT NULL,
    CONSTRAINT cashback_configs_max_cart_percent_check CHECK (((max_cart_percent IS NULL) OR ((max_cart_percent > (0)::numeric) AND (max_cart_percent <= (100)::numeric)))),
    CONSTRAINT cashback_configs_min_credit_check CHECK ((min_credit_value >= (0)::numeric)),
    CONSTRAINT cashback_configs_min_order_mode_check CHECK ((min_order_mode = ANY (ARRAY['none'::text, 'fixed'::text, 'multiple'::text]))),
    CONSTRAINT cashback_configs_min_order_value_check CHECK (((min_order_value IS NULL) OR (min_order_value >= (0)::numeric))),
    CONSTRAINT cashback_configs_release_delay_check CHECK (((release_delay_days >= 0) AND (release_delay_days <= 365)))
);


--
-- Name: cashback_credits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cashback_credits (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    config_id uuid,
    integration_id uuid,
    order_number text NOT NULL,
    order_ref text,
    li_customer_id text,
    customer_name text,
    customer_email text,
    customer_phone text,
    customer_cpf text,
    customer_key text,
    base_amount numeric DEFAULT 0 NOT NULL,
    credit_amount numeric DEFAULT 0 NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    release_at timestamp with time zone DEFAULT now() NOT NULL,
    released_at timestamp with time zone,
    coupon_id uuid,
    skip_reason text,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cashback_credits_amount_check CHECK (((base_amount >= (0)::numeric) AND (credit_amount >= (0)::numeric))),
    CONSTRAINT cashback_credits_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'releasing'::text, 'released'::text, 'cancelled'::text, 'skipped'::text, 'failed'::text])))
);


--
-- Name: cashback_exclusions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cashback_exclusions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    customer_key text NOT NULL,
    email text,
    phone text,
    name text,
    reason text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT cashback_exclusions_contact_check CHECK (((COALESCE(btrim(email), ''::text) <> ''::text) OR (COALESCE(btrim(phone), ''::text) <> ''::text)))
);


--
-- Name: cashback_executions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cashback_executions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    config_id uuid,
    coupon_id uuid,
    reminder_id uuid,
    order_id text,
    order_number text,
    coupon_code text,
    action_type text NOT NULL,
    status text DEFAULT 'success'::text NOT NULL,
    error_message text,
    tokens_used integer DEFAULT 1,
    metadata jsonb,
    executed_at timestamp with time zone DEFAULT now() NOT NULL,
    tenant_id uuid
);


--
-- Name: cashback_reminders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.cashback_reminders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    coupon_id uuid NOT NULL,
    config_id uuid,
    reminder_number integer NOT NULL,
    scheduled_date date NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    message text,
    webhook_url text,
    webhook_payload jsonb,
    sent_at timestamp with time zone,
    error_message text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tenant_id uuid
);


--
-- Name: chatbot_flow_edges; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chatbot_flow_edges (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    flow_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    source_node_id uuid NOT NULL,
    target_node_id uuid NOT NULL,
    condition jsonb,
    created_at timestamp with time zone DEFAULT now()
);

ALTER TABLE ONLY public.chatbot_flow_edges REPLICA IDENTITY FULL;


--
-- Name: chatbot_flow_nodes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chatbot_flow_nodes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    flow_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    node_type text NOT NULL,
    label text,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    position_x double precision DEFAULT 0 NOT NULL,
    position_y double precision DEFAULT 0 NOT NULL,
    is_entry boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT chatbot_flow_nodes_node_type_check CHECK ((node_type = ANY (ARRAY['start'::text, 'message'::text, 'question'::text, 'condition'::text, 'action'::text, 'end'::text])))
);

ALTER TABLE ONLY public.chatbot_flow_nodes REPLICA IDENTITY FULL;


--
-- Name: chatbot_flow_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chatbot_flow_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    flow_id uuid NOT NULL,
    session jsonb DEFAULT '{}'::jsonb NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone
);


--
-- Name: chatbot_flows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chatbot_flows (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    description text,
    is_active boolean DEFAULT true NOT NULL,
    is_published boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    trigger_keywords text[] DEFAULT '{}'::text[] NOT NULL
);

ALTER TABLE ONLY public.chatbot_flows REPLICA IDENTITY FULL;


--
-- Name: churn_campaign_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.churn_campaign_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text DEFAULT 'Campanha Anti-Churn'::text NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    churn_threshold numeric DEFAULT 0.7 NOT NULL,
    channel text DEFAULT 'whatsapp'::text NOT NULL,
    whatsapp_integration_id uuid,
    whatsapp_message text,
    email_subject text,
    email_body text,
    cooldown_days integer DEFAULT 30 NOT NULL,
    last_run_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: churn_campaign_triggers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.churn_campaign_triggers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    config_id uuid NOT NULL,
    customer_id text,
    customer_email text,
    customer_phone text,
    customer_name text,
    churn_probability numeric,
    channel text,
    triggered_at timestamp with time zone DEFAULT now()
);


--
-- Name: circuit_breaker_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.circuit_breaker_state (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider text NOT NULL,
    tenant_id uuid NOT NULL,
    state text DEFAULT 'closed'::text NOT NULL,
    failure_count integer DEFAULT 0 NOT NULL,
    last_failure_at timestamp with time zone,
    last_success_at timestamp with time zone,
    last_error text,
    opened_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: contact_blocks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contact_blocks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    phone_e164 text NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    source text DEFAULT 'manual'::text NOT NULL,
    contact_name text,
    conversation_id uuid,
    message_text text,
    CONSTRAINT contact_blocks_source_check CHECK ((source = ANY (ARRAY['manual'::text, 'optout'::text])))
);


--
-- Name: contact_custom_field_values; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contact_custom_field_values (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    contact_id uuid NOT NULL,
    field_id uuid NOT NULL,
    value text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: contact_custom_fields; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contact_custom_fields (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    field_type text DEFAULT 'text'::text NOT NULL,
    is_required boolean DEFAULT false NOT NULL,
    options jsonb,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: contact_merges; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contact_merges (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    primary_contact_id uuid NOT NULL,
    merged_contact_id uuid NOT NULL,
    similarity_score integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'suggested'::text NOT NULL,
    merged_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: contact_policies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contact_policies (
    tenant_id uuid NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    daily_cap integer DEFAULT 3 NOT NULL,
    broadcast_gap_hours integer DEFAULT 24 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT contact_policies_broadcast_gap_hours_check CHECK (((broadcast_gap_hours >= 0) AND (broadcast_gap_hours <= 168))),
    CONSTRAINT contact_policies_daily_cap_check CHECK (((daily_cap >= 1) AND (daily_cap <= 20)))
);


--
-- Name: contacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.contacts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    li_customer_id uuid,
    phone character varying(20) NOT NULL,
    name character varying(255),
    email character varying(255),
    avatar_url text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: conversation_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conversation_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    conversation_id uuid NOT NULL,
    event_type text NOT NULL,
    actor_user_id uuid,
    payload_json jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: conversation_tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conversation_tags (
    conversation_id uuid NOT NULL,
    tag_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: conversations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.conversations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    contact_id uuid NOT NULL,
    integration_id uuid,
    chatwoot_conversation_id integer,
    status character varying(20) DEFAULT 'bot'::character varying NOT NULL,
    assigned_to uuid,
    ai_enabled boolean DEFAULT true NOT NULL,
    last_message_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    kanban_column_id uuid,
    current_ai_agent_id uuid,
    pending_ai_response_at timestamp with time zone,
    buffered_message_ids uuid[] DEFAULT '{}'::uuid[],
    verification_state text,
    verification_data jsonb,
    awaiting_phone_input boolean DEFAULT false,
    lead_capture_state text,
    lead_capture_data jsonb DEFAULT '{}'::jsonb,
    last_incoming_message_id text,
    inbox_id uuid,
    channel_id uuid,
    handoff_mode boolean DEFAULT false NOT NULL,
    bot_state_json jsonb,
    priority text DEFAULT 'normal'::text NOT NULL,
    last_inbound_at timestamp with time zone,
    last_outbound_at timestamp with time zone,
    closed_at timestamp with time zone,
    source text DEFAULT 'organic'::text NOT NULL,
    bot_locked_until timestamp with time zone,
    first_response_at timestamp with time zone,
    csat_score smallint,
    csat_submitted_at timestamp with time zone,
    csat_token uuid DEFAULT gen_random_uuid(),
    intent text,
    ai_sentiment text,
    CONSTRAINT conversations_csat_score_check CHECK (((csat_score >= 1) AND (csat_score <= 5))),
    CONSTRAINT conversations_priority_check CHECK ((priority = ANY (ARRAY['low'::text, 'normal'::text, 'high'::text])))
);

ALTER TABLE ONLY public.conversations REPLICA IDENTITY FULL;


--
-- Name: crm_segments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.crm_segments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    filters jsonb DEFAULT '[]'::jsonb NOT NULL,
    contact_count integer DEFAULT 0 NOT NULL,
    last_computed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: customer_rfm_category_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customer_rfm_category_snapshots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    source_type text NOT NULL,
    customer_id text NOT NULL,
    customer_name text,
    category_name text NOT NULL,
    last_order_date timestamp with time zone,
    recency_days integer,
    orders_count integer,
    revenue_total numeric(12,2),
    aov numeric(12,2),
    r_score integer,
    f_score integer,
    m_score integer,
    rfm_score text,
    segment_name text,
    reference_date date DEFAULT CURRENT_DATE NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: customer_rfm_profit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customer_rfm_profit (
    integration_id uuid NOT NULL,
    customer_id text NOT NULL,
    tenant_id uuid NOT NULL,
    profit_in_window numeric(14,2) DEFAULT 0 NOT NULL,
    orders_missing_cost integer DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: customer_rfm_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customer_rfm_snapshots (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    source_type text NOT NULL,
    customer_id text NOT NULL,
    customer_name text,
    customer_email text,
    customer_phone text,
    customer_doc text,
    last_order_date timestamp with time zone,
    recency_days integer,
    orders_count integer,
    revenue_total numeric DEFAULT 0,
    aov numeric DEFAULT 0,
    avg_order_interval_days numeric,
    r_score integer,
    f_score integer,
    m_score integer,
    rfm_score text,
    segment_name text,
    segment_action text,
    churn_risk text DEFAULT 'saudavel'::text,
    reference_date date DEFAULT CURRENT_DATE NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    predicted_next_purchase_date date,
    purchase_probability_7d numeric(5,2),
    purchase_probability_15d numeric(5,2),
    purchase_probability_30d numeric(5,2),
    ideal_offer_window_start integer,
    ideal_offer_window_end integer,
    first_purchase_date date,
    ltv_predicted_12m numeric DEFAULT 0,
    churn_probability numeric DEFAULT 0,
    in_window boolean DEFAULT true NOT NULL,
    orders_in_window integer,
    revenue_in_window numeric,
    coupon_orders_in_window integer,
    priority_group text,
    CONSTRAINT customer_rfm_snapshots_priority_group_check CHECK (((priority_group IS NULL) OR (priority_group = ANY (ARRAY['proteger'::text, 'recuperar'::text, 'desenvolver'::text, 'reativar'::text]))))
);

ALTER TABLE ONLY public.customer_rfm_snapshots REPLICA IDENTITY FULL;


--
-- Name: customer_rfm_clients; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.customer_rfm_clients WITH (security_invoker='true') AS
 SELECT s.id,
    s.tenant_id,
    s.integration_id,
    s.source_type,
    s.customer_id,
    s.customer_name,
    s.customer_email,
    s.customer_phone,
    s.customer_doc,
    s.last_order_date,
    s.recency_days,
    s.orders_count,
    s.revenue_total,
    s.aov,
    s.avg_order_interval_days,
    s.r_score,
    s.f_score,
    s.m_score,
    s.rfm_score,
    s.segment_name,
    s.segment_action,
    s.churn_risk,
    s.reference_date,
    s.created_at,
    s.updated_at,
    s.predicted_next_purchase_date,
    s.purchase_probability_7d,
    s.purchase_probability_15d,
    s.purchase_probability_30d,
    s.ideal_offer_window_start,
    s.ideal_offer_window_end,
    s.first_purchase_date,
    s.ltv_predicted_12m,
    s.churn_probability,
    s.in_window,
    s.orders_in_window,
    s.revenue_in_window,
    s.coupon_orders_in_window,
    s.priority_group,
    p.profit_in_window,
    p.orders_missing_cost
   FROM (public.customer_rfm_snapshots s
     LEFT JOIN public.customer_rfm_profit p ON (((p.integration_id = s.integration_id) AND (p.customer_id = s.customer_id))));


--
-- Name: customer_rfm_latest; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.customer_rfm_latest WITH (security_invoker='true') AS
 SELECT DISTINCT ON (tenant_id, (public.customer_key(customer_email, customer_phone))) tenant_id,
    public.customer_key(customer_email, customer_phone) AS customer_key,
    id AS snapshot_id,
    customer_id,
    customer_name,
    customer_email,
    customer_phone,
    segment_name,
    segment_action,
    churn_risk,
    rfm_score,
    recency_days,
    orders_count,
    revenue_total,
    aov,
    last_order_date,
    first_purchase_date,
    reference_date
   FROM public.customer_rfm_snapshots s
  WHERE (public.customer_key(customer_email, customer_phone) IS NOT NULL)
  ORDER BY tenant_id, (public.customer_key(customer_email, customer_phone)), reference_date DESC, created_at DESC;


--
-- Name: customer_tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customer_tags (
    tenant_id uuid NOT NULL,
    customer_id uuid NOT NULL,
    tag_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: customer_touches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.customer_touches (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    email text,
    phone text,
    channel text NOT NULL,
    purpose text NOT NULL,
    module_ref text,
    sent_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT customer_touches_channel_check CHECK ((channel = ANY (ARRAY['email'::text, 'whatsapp'::text]))),
    CONSTRAINT customer_touches_purpose_check CHECK ((purpose = ANY (ARRAY['campaign'::text, 'bulk'::text, 'recovery'::text, 'welcome'::text, 'cashback'::text, 'cashback_reminder'::text, 'birthday'::text, 'reactivation'::text, 'order_status'::text]))),
    CONSTRAINT customer_touches_who CHECK (((email IS NOT NULL) OR (phone IS NOT NULL)))
);


--
-- Name: dead_letter_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.dead_letter_queue (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    source_queue text NOT NULL,
    source_item_id uuid NOT NULL,
    channel_type text NOT NULL,
    channel_id uuid,
    destination text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    error_message text,
    error_code text,
    attempts integer DEFAULT 0 NOT NULL,
    correlation_id text,
    metadata jsonb,
    status text DEFAULT 'dead'::text NOT NULL,
    retried_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: domain_event_deliveries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.domain_event_deliveries (
    event_id uuid NOT NULL,
    consumer text NOT NULL,
    status text DEFAULT 'done'::text NOT NULL,
    detail text,
    processed_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: email_campaign_conversions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_campaign_conversions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    campaign_id uuid NOT NULL,
    platform text NOT NULL,
    order_id uuid NOT NULL,
    order_number text,
    customer_email text,
    order_total numeric DEFAULT 0 NOT NULL,
    ordered_at timestamp with time zone NOT NULL,
    attribution_type text NOT NULL,
    touch_at timestamp with time zone,
    coupon_code text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT email_campaign_conversions_attribution_type_check CHECK ((attribution_type = ANY (ARRAY['coupon'::text, 'utm'::text, 'click'::text, 'open'::text, 'recovery'::text]))),
    CONSTRAINT email_campaign_conversions_platform_check CHECK ((platform = ANY (ARRAY['loja_integrada'::text, 'bling'::text, 'nuvemshop'::text])))
);


--
-- Name: email_campaign_coupons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_campaign_coupons (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    campaign_id uuid NOT NULL,
    recipient_email text NOT NULL,
    code text NOT NULL,
    li_coupon_id integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: email_campaign_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_campaign_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    campaign_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    event_type text NOT NULL,
    event_data jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    recipient_email text,
    recipient_name text,
    status text,
    error_message text,
    sent_at timestamp with time zone,
    delivered_at timestamp with time zone,
    is_test boolean DEFAULT false NOT NULL,
    sender_email text
);


--
-- Name: email_campaigns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_campaigns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    internal_name text NOT NULL,
    subject text NOT NULL,
    preheader text,
    sender_name text NOT NULL,
    sender_email text NOT NULL,
    reply_to text,
    campaign_type public.email_campaign_type NOT NULL,
    status public.email_campaign_status DEFAULT 'draft'::public.email_campaign_status NOT NULL,
    scheduled_at timestamp with time zone,
    audience_type text,
    audience_reference text,
    content_json jsonb,
    content_html text,
    template_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    total_recipients integer DEFAULT 0,
    total_sent integer DEFAULT 0,
    total_delivered integer DEFAULT 0,
    total_opened integer DEFAULT 0,
    total_clicked integer DEFAULT 0,
    total_bounced integer DEFAULT 0,
    total_complained integer DEFAULT 0,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    error_message text,
    is_archived boolean DEFAULT false,
    has_unsubscribe_link boolean DEFAULT false,
    compliance_checked_at timestamp with time zone,
    total_unsubscribed integer DEFAULT 0,
    email_integration_id uuid,
    ab_test_id uuid,
    ab_variant text,
    ab_split_pct integer DEFAULT 50,
    ab_offset_pct integer DEFAULT 0,
    coupon_codes text[] DEFAULT '{}'::text[] NOT NULL,
    attribution_window_days integer DEFAULT 7 NOT NULL,
    unique_opens integer DEFAULT 0 NOT NULL,
    unique_clicks integer DEFAULT 0 NOT NULL,
    attribution_refreshed_at timestamp with time zone,
    send_lease_until timestamp with time zone,
    skip_recent_days integer,
    unique_coupon jsonb,
    ab_auto_winner boolean DEFAULT false NOT NULL,
    ab_winner_hours integer,
    ab_winner_variant text,
    ab_winner_decided_at timestamp with time zone,
    ab_winner_detail jsonb,
    flow_kind text,
    flow_step text,
    CONSTRAINT email_campaigns_ab_winner_hours_check CHECK (((ab_winner_hours IS NULL) OR ((ab_winner_hours >= 1) AND (ab_winner_hours <= 72)))),
    CONSTRAINT email_campaigns_ab_winner_variant_check CHECK (((ab_winner_variant IS NULL) OR (ab_winner_variant = ANY (ARRAY['A'::text, 'B'::text])))),
    CONSTRAINT email_campaigns_attribution_window_check CHECK (((attribution_window_days >= 1) AND (attribution_window_days <= 30))),
    CONSTRAINT email_campaigns_flow_kind_check CHECK (((flow_kind IS NULL) OR (flow_kind = ANY (ARRAY['cart'::text, 'browse'::text, 'order'::text, 'welcome'::text, 'system'::text])))),
    CONSTRAINT email_campaigns_skip_recent_days_check CHECK (((skip_recent_days IS NULL) OR ((skip_recent_days >= 1) AND (skip_recent_days <= 90))))
);


--
-- Name: email_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    campaign_id uuid NOT NULL,
    log_id uuid,
    event_type text NOT NULL,
    recipient_email text NOT NULL,
    link_url text,
    user_agent text,
    ip_address text,
    metadata jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT email_events_event_type_check CHECK ((event_type = ANY (ARRAY['open'::text, 'click'::text, 'bounce'::text, 'complaint'::text, 'unsubscribe'::text, 'delivered'::text, 'bot_open'::text, 'bot_click'::text, 'test_open'::text, 'test_click'::text])))
);


--
-- Name: email_integration_senders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_integration_senders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    sender_email text NOT NULL,
    sender_name text,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: email_integrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_integrations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    sender_email text NOT NULL,
    smtp_host text NOT NULL,
    smtp_port integer DEFAULT 587 NOT NULL,
    smtp_user text NOT NULL,
    smtp_password text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tenant_id uuid,
    smtp_secure boolean DEFAULT false,
    smtp_tls boolean DEFAULT true,
    reply_to text,
    sender_name text,
    daily_send_limit integer,
    max_sends_per_second integer,
    smtp_password_encrypted text
);


--
-- Name: email_suppression_list; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_suppression_list (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    email text NOT NULL,
    reason text NOT NULL,
    source text,
    campaign_id uuid,
    metadata jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT email_suppression_list_reason_check CHECK ((reason = ANY (ARRAY['unsubscribed'::text, 'bounced'::text, 'complained'::text, 'invalid'::text, 'blocked'::text])))
);


--
-- Name: email_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    description text,
    template_type public.email_template_type NOT NULL,
    content_json jsonb,
    content_html text,
    thumbnail_url text,
    is_system boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_active boolean DEFAULT true
);


--
-- Name: email_unsubscribe_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.email_unsubscribe_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    campaign_id uuid NOT NULL,
    recipient_email text NOT NULL,
    recipient_name text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    used_at timestamp with time zone,
    last_opened_at timestamp with time zone,
    last_clicked_at timestamp with time zone,
    is_test boolean DEFAULT false NOT NULL
);


--
-- Name: function_metrics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.function_metrics (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    function_name text NOT NULL,
    tenant_id uuid,
    correlation_id text,
    status text DEFAULT 'ok'::text NOT NULL,
    duration_ms integer,
    items_processed integer DEFAULT 0,
    items_failed integer DEFAULT 0,
    items_dead integer DEFAULT 0,
    error_message text,
    metadata jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: ga4_order_sources; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.ga4_order_sources (
    tenant_id uuid NOT NULL,
    transaction_id text NOT NULL,
    purchase_date date,
    session_source text,
    session_medium text,
    session_campaign text,
    session_channel_group text,
    first_source text,
    first_medium text,
    revenue numeric(12,2),
    fetched_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: generated_coupons; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.generated_coupons (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    config_id uuid,
    coupon_code text NOT NULL,
    discount_percentage numeric NOT NULL,
    customer_email text,
    customer_phone text,
    order_id text,
    expires_at timestamp with time zone,
    used_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    customer_name text,
    customer_cpf text,
    coupon_value numeric,
    used_in_order_id text,
    used_order_value numeric,
    tenant_id uuid,
    integration_id uuid,
    li_coupon_id integer,
    source text DEFAULT 'cashback'::text,
    coupon_type text,
    coupon_description text,
    li_data_inicio timestamp with time zone,
    li_data_fim timestamp with time zone,
    li_quantidade_uso_maximo integer,
    li_quantidade_usada integer DEFAULT 0,
    li_ativo boolean,
    li_valor_minimo numeric,
    li_quantidade_por_cliente integer,
    li_cumulativo boolean,
    origin_type text,
    origin_id uuid,
    origin_ref text,
    issue_status text DEFAULT 'issued'::text NOT NULL,
    CONSTRAINT generated_coupons_issue_status_check CHECK ((issue_status = ANY (ARRAY['pending'::text, 'issued'::text]))),
    CONSTRAINT generated_coupons_origin_type_check CHECK (((origin_type IS NULL) OR (origin_type = ANY (ARRAY['cashback'::text, 'birthday'::text, 'reactivation'::text, 'email_campaign'::text, 'recovery'::text, 'welcome'::text, 'manual'::text, 'loyalty'::text, 'imported'::text]))))
);

ALTER TABLE ONLY public.generated_coupons REPLICA IDENTITY FULL;


--
-- Name: google_ads_account_budget; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_account_budget (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    account_budget_id bigint NOT NULL,
    status text NOT NULL,
    approved_spending_limit_micros bigint,
    adjusted_spending_limit_micros bigint,
    amount_served_micros bigint DEFAULT 0 NOT NULL,
    approved_start_date_time timestamp with time zone,
    approved_end_date_time timestamp with time zone,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_campaign_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_campaign_daily (
    account_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    campaign_id bigint NOT NULL,
    date date NOT NULL,
    impressions bigint DEFAULT 0 NOT NULL,
    clicks bigint DEFAULT 0 NOT NULL,
    cost_micros bigint DEFAULT 0 NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL,
    all_conversions numeric(18,4) DEFAULT 0 NOT NULL,
    all_conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    view_through_conversions bigint DEFAULT 0 NOT NULL,
    interactions bigint DEFAULT 0 NOT NULL
);


--
-- Name: google_ads_campaign_monthly; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.google_ads_campaign_monthly WITH (security_invoker='true') AS
 SELECT tenant_id,
    account_id,
    campaign_id,
    (date_trunc('month'::text, (date)::timestamp with time zone))::date AS month,
    (sum(impressions))::bigint AS impressions,
    (sum(clicks))::bigint AS clicks,
    (sum(cost_micros))::bigint AS cost_micros,
    sum(conversions) AS conversions,
    sum(conversions_value) AS conversions_value,
    count(*) FILTER (WHERE (cost_micros > 0)) AS days_with_spend
   FROM public.google_ads_campaign_daily
  GROUP BY tenant_id, account_id, campaign_id, (date_trunc('month'::text, (date)::timestamp with time zone));


--
-- Name: google_ads_account_monthly; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.google_ads_account_monthly WITH (security_invoker='true') AS
 SELECT tenant_id,
    account_id,
    month,
    (sum(impressions))::bigint AS impressions,
    (sum(clicks))::bigint AS clicks,
    (sum(cost_micros))::bigint AS cost_micros,
    sum(conversions) AS conversions,
    sum(conversions_value) AS conversions_value
   FROM public.google_ads_campaign_monthly
  GROUP BY tenant_id, account_id, month;


--
-- Name: google_ads_accounts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_accounts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    customer_id text NOT NULL,
    login_customer_id text,
    descriptive_name text,
    currency_code text,
    time_zone text,
    status text DEFAULT 'active'::text NOT NULL,
    mode text DEFAULT 'read_only'::text NOT NULL,
    guardrails jsonb DEFAULT '{}'::jsonb NOT NULL,
    last_synced_at timestamp with time zone,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    customer_status text,
    billing_status text,
    auto_tagging_enabled boolean,
    conversion_tracking_status text,
    optimization_score numeric(6,4),
    deep_synced_at timestamp with time zone,
    offline_conversion_action_id bigint,
    CONSTRAINT google_ads_accounts_customer_id_check CHECK ((customer_id ~ '^[0-9]{10}$'::text)),
    CONSTRAINT google_ads_accounts_login_customer_id_check CHECK (((login_customer_id IS NULL) OR (login_customer_id ~ '^[0-9]{10}$'::text))),
    CONSTRAINT google_ads_accounts_mode_check CHECK ((mode = ANY (ARRAY['read_only'::text, 'approval'::text, 'auto'::text]))),
    CONSTRAINT google_ads_accounts_status_check CHECK ((status = ANY (ARRAY['active'::text, 'paused'::text, 'error'::text])))
);


--
-- Name: google_ads_action_outcomes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_action_outcomes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    audit_id uuid NOT NULL,
    horizon_days integer NOT NULL,
    action_kind text NOT NULL,
    entity text NOT NULL,
    campaign_id bigint,
    applied_at timestamp with time zone NOT NULL,
    before_metrics jsonb NOT NULL,
    after_metrics jsonb NOT NULL,
    verdict text NOT NULL,
    note text,
    evaluated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT google_ads_action_outcomes_horizon_days_check CHECK ((horizon_days = ANY (ARRAY[7, 14]))),
    CONSTRAINT google_ads_action_outcomes_verdict_check CHECK ((verdict = ANY (ARRAY['improved'::text, 'neutral'::text, 'worsened'::text, 'insufficient'::text, 'expected'::text])))
);


--
-- Name: google_ads_ad_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_ad_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    ad_group_id bigint NOT NULL,
    campaign_id bigint NOT NULL,
    name text NOT NULL,
    status text NOT NULL,
    type text,
    cpc_bid_micros bigint,
    impressions bigint DEFAULT 0 NOT NULL,
    clicks bigint DEFAULT 0 NOT NULL,
    cost_micros bigint DEFAULT 0 NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_ads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_ads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    ad_id bigint NOT NULL,
    ad_group_id bigint NOT NULL,
    campaign_id bigint NOT NULL,
    type text,
    name text,
    status text NOT NULL,
    ad_strength text,
    approval_status text,
    final_url text,
    headlines jsonb DEFAULT '[]'::jsonb NOT NULL,
    descriptions jsonb DEFAULT '[]'::jsonb NOT NULL,
    impressions bigint DEFAULT 0 NOT NULL,
    clicks bigint DEFAULT 0 NOT NULL,
    cost_micros bigint DEFAULT 0 NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_asset_group_assets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_asset_group_assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    asset_group_id bigint NOT NULL,
    asset_id bigint NOT NULL,
    field_type text NOT NULL,
    status text,
    asset_type text,
    name text,
    text text,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_asset_groups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_asset_groups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    asset_group_id bigint NOT NULL,
    campaign_id bigint NOT NULL,
    name text NOT NULL,
    status text NOT NULL,
    ad_strength text,
    primary_status text,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_audit_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_audit_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid,
    recommendation_id uuid,
    actor text NOT NULL,
    action text NOT NULL,
    entity text,
    before_state jsonb,
    after_state jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_bidding_strategies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_bidding_strategies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    strategy_id bigint NOT NULL,
    name text,
    type text,
    target_roas numeric(12,4),
    target_cpa_micros bigint,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_campaign_conversions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_campaign_conversions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    campaign_id bigint NOT NULL,
    month date NOT NULL,
    conversion_action_name text NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_campaign_lifetime; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.google_ads_campaign_lifetime WITH (security_invoker='true') AS
 SELECT tenant_id,
    account_id,
    campaign_id,
    (sum(impressions))::bigint AS impressions,
    (sum(clicks))::bigint AS clicks,
    (sum(cost_micros))::bigint AS cost_micros,
    sum(conversions) AS conversions,
    sum(conversions_value) AS conversions_value,
    min(date) FILTER (WHERE (cost_micros > 0)) AS first_spend_date,
    max(date) FILTER (WHERE (cost_micros > 0)) AS last_spend_date
   FROM public.google_ads_campaign_daily
  GROUP BY tenant_id, account_id, campaign_id;


--
-- Name: google_ads_campaign_targets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_campaign_targets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    campaign_id bigint NOT NULL,
    target_type text NOT NULL,
    target_value numeric(18,4) NOT NULL,
    monthly_budget_cap_micros bigint,
    notes text,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT google_ads_campaign_targets_monthly_budget_cap_micros_check CHECK (((monthly_budget_cap_micros IS NULL) OR (monthly_budget_cap_micros > 0))),
    CONSTRAINT google_ads_campaign_targets_notes_check CHECK (((notes IS NULL) OR (length(notes) <= 2000))),
    CONSTRAINT google_ads_campaign_targets_target_type_check CHECK ((target_type = ANY (ARRAY['cpa_max'::text, 'roas_min'::text]))),
    CONSTRAINT google_ads_campaign_targets_target_value_check CHECK ((target_value > (0)::numeric))
);


--
-- Name: google_ads_campaigns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_campaigns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    campaign_id bigint NOT NULL,
    name text NOT NULL,
    status text NOT NULL,
    channel_type text,
    bidding_strategy_type text,
    daily_budget_micros bigint,
    start_date date,
    end_date date,
    synced_at timestamp with time zone DEFAULT now() NOT NULL,
    serving_status text,
    primary_status text,
    primary_status_reasons text[] DEFAULT '{}'::text[] NOT NULL,
    budget_resource_name text,
    budget_explicitly_shared boolean,
    optimization_score numeric(6,4),
    target_roas numeric(12,4),
    target_cpa_micros bigint,
    bidding_strategy_resource text,
    search_network boolean,
    content_network boolean
);


--
-- Name: google_ads_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_changes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    event_key text NOT NULL,
    changed_at timestamp with time zone NOT NULL,
    resource_type text,
    operation text,
    changed_fields text,
    user_email text,
    client_type text,
    campaign_resource text,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_conversion_actions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_conversion_actions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    conversion_action_id bigint NOT NULL,
    name text NOT NULL,
    status text NOT NULL,
    type text,
    category text,
    origin text,
    primary_for_goal boolean,
    include_in_conversions_metric boolean,
    counting_type text,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_conversion_goals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_conversion_goals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    category text NOT NULL,
    origin text NOT NULL,
    biddable boolean,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_conversion_monthly; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_conversion_monthly (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    month date NOT NULL,
    conversion_action_name text NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_conversion_lifetime; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.google_ads_conversion_lifetime WITH (security_invoker='true') AS
 SELECT tenant_id,
    account_id,
    conversion_action_name,
    sum(conversions) AS conversions,
    sum(conversions_value) AS conversions_value,
    min(month) AS first_month,
    max(month) AS last_month
   FROM public.google_ads_conversion_monthly
  GROUP BY tenant_id, account_id, conversion_action_name;


--
-- Name: google_ads_demographics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_demographics (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    campaign_id bigint NOT NULL,
    dimension text NOT NULL,
    value text NOT NULL,
    impressions bigint DEFAULT 0 NOT NULL,
    clicks bigint DEFAULT 0 NOT NULL,
    cost_micros bigint DEFAULT 0 NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT google_ads_demographics_dimension_check CHECK ((dimension = ANY (ARRAY['age'::text, 'gender'::text])))
);


--
-- Name: google_ads_device_monthly; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_device_monthly (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    campaign_id bigint NOT NULL,
    device text NOT NULL,
    month date NOT NULL,
    impressions bigint DEFAULT 0 NOT NULL,
    clicks bigint DEFAULT 0 NOT NULL,
    cost_micros bigint DEFAULT 0 NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_geo_stats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_geo_stats (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    campaign_id bigint NOT NULL,
    region_key text NOT NULL,
    region_name text,
    location_type text DEFAULT 'UNKNOWN'::text NOT NULL,
    impressions bigint DEFAULT 0 NOT NULL,
    clicks bigint DEFAULT 0 NOT NULL,
    cost_micros bigint DEFAULT 0 NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_geo_totals; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.google_ads_geo_totals WITH (security_invoker='true') AS
 SELECT tenant_id,
    account_id,
    region_key,
    max(region_name) AS region_name,
    (sum(impressions))::bigint AS impressions,
    (sum(clicks))::bigint AS clicks,
    (sum(cost_micros))::bigint AS cost_micros,
    sum(conversions) AS conversions,
    sum(conversions_value) AS conversions_value
   FROM public.google_ads_geo_stats
  GROUP BY tenant_id, account_id, region_key;


--
-- Name: google_ads_google_recommendations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_google_recommendations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    rec_key text NOT NULL,
    type text NOT NULL,
    campaign_id bigint,
    dismissed boolean DEFAULT false NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_hour_stats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_hour_stats (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    year smallint NOT NULL,
    day_of_week text NOT NULL,
    hour smallint NOT NULL,
    impressions bigint DEFAULT 0 NOT NULL,
    clicks bigint DEFAULT 0 NOT NULL,
    cost_micros bigint DEFAULT 0 NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_impression_share; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_impression_share (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    campaign_id bigint NOT NULL,
    month date NOT NULL,
    impressions bigint DEFAULT 0 NOT NULL,
    search_impression_share numeric(7,6),
    search_top_impression_share numeric(7,6),
    search_abs_top_impression_share numeric(7,6),
    search_budget_lost_share numeric(7,6),
    search_rank_lost_share numeric(7,6),
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_keywords; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_keywords (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    ad_group_id bigint NOT NULL,
    criterion_id bigint NOT NULL,
    campaign_id bigint NOT NULL,
    text text NOT NULL,
    match_type text,
    status text NOT NULL,
    negative boolean DEFAULT false NOT NULL,
    quality_score smallint,
    creative_quality text,
    landing_page_quality text,
    predicted_ctr text,
    cpc_bid_micros bigint,
    impressions bigint DEFAULT 0 NOT NULL,
    clicks bigint DEFAULT 0 NOT NULL,
    cost_micros bigint DEFAULT 0 NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_landing_pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_landing_pages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    url text NOT NULL,
    speed_score smallint,
    mobile_friendly_clicks_pct numeric(7,6),
    impressions bigint DEFAULT 0 NOT NULL,
    clicks bigint DEFAULT 0 NOT NULL,
    cost_micros bigint DEFAULT 0 NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_negatives; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_negatives (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    source text NOT NULL,
    ref_id text NOT NULL,
    campaign_id bigint,
    text text,
    match_type text,
    type text,
    member_count integer,
    synced_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT google_ads_negatives_source_check CHECK ((source = ANY (ARRAY['campaign'::text, 'shared_set'::text])))
);


--
-- Name: google_ads_offline_conversions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_offline_conversions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    order_number text NOT NULL,
    campaign_id bigint,
    gclid text,
    value numeric(12,2) DEFAULT 0 NOT NULL,
    conversion_time timestamp with time zone NOT NULL,
    li_status text,
    status text DEFAULT 'waiting'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    uploaded_at timestamp with time zone,
    retracted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT google_ads_offline_conversions_status_check CHECK ((status = ANY (ARRAY['waiting'::text, 'uploaded'::text, 'failed'::text, 'retracted'::text, 'skipped'::text])))
);


--
-- Name: google_ads_products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    item_id text NOT NULL,
    title text,
    brand text,
    type_l1 text,
    impressions bigint DEFAULT 0 NOT NULL,
    clicks bigint DEFAULT 0 NOT NULL,
    cost_micros bigint DEFAULT 0 NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_recommendations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_recommendations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    agent text NOT NULL,
    kind text NOT NULL,
    title text NOT NULL,
    rationale text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    risk text DEFAULT 'medium'::text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    decided_by uuid,
    decided_at timestamp with time zone,
    applied_at timestamp with time zone,
    error text,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    dedupe_key text,
    severity text,
    CONSTRAINT google_ads_recommendations_risk_check CHECK ((risk = ANY (ARRAY['low'::text, 'medium'::text, 'high'::text]))),
    CONSTRAINT google_ads_recommendations_severity_check CHECK (((severity IS NULL) OR (severity = ANY (ARRAY['critical'::text, 'high'::text, 'medium'::text, 'low'::text])))),
    CONSTRAINT google_ads_recommendations_size_check CHECK (((length(title) <= 300) AND (length(rationale) <= 8000) AND (length((payload)::text) <= 20000))),
    CONSTRAINT google_ads_recommendations_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'approved'::text, 'rejected'::text, 'applied'::text, 'failed'::text, 'expired'::text, 'blocked'::text, 'resolved'::text])))
);


--
-- Name: google_ads_search_terms; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_search_terms (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    campaign_id bigint NOT NULL,
    ad_group_id bigint NOT NULL,
    search_term text NOT NULL,
    year smallint NOT NULL,
    status text,
    impressions bigint DEFAULT 0 NOT NULL,
    clicks bigint DEFAULT 0 NOT NULL,
    cost_micros bigint DEFAULT 0 NOT NULL,
    conversions numeric(18,4) DEFAULT 0 NOT NULL,
    conversions_value numeric(18,4) DEFAULT 0 NOT NULL,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: google_ads_unit_economics; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_unit_economics (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    window_months integer DEFAULT 24 NOT NULL,
    metrics jsonb NOT NULL,
    reconciliation jsonb DEFAULT '[]'::jsonb NOT NULL,
    computed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT google_ads_unit_economics_window_months_check CHECK (((window_months >= 3) AND (window_months <= 60)))
);


--
-- Name: google_ads_user_lists; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.google_ads_user_lists (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    account_id uuid NOT NULL,
    user_list_id bigint NOT NULL,
    name text NOT NULL,
    type text,
    size_for_search bigint,
    size_for_display bigint,
    membership_status text,
    membership_life_span integer,
    synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: inbox_routing_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inbox_routing_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    channel text NOT NULL,
    condition_type text DEFAULT 'all'::text NOT NULL,
    condition_value text,
    target_inbox_id uuid,
    target_type text DEFAULT 'inbox'::text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    sort_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: inboxes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.inboxes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    channel_id uuid NOT NULL,
    bot_enabled boolean DEFAULT false NOT NULL,
    sla_first_response_minutes integer,
    sla_resolution_minutes integer,
    business_hours_json jsonb,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    ai_agent_id uuid,
    integration_id uuid
);


--
-- Name: instagram_ad_welcome_flows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_ad_welcome_flows (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    name text NOT NULL,
    campaign_id text,
    adset_id text,
    ad_id text,
    flow_id uuid,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_ai_flow_drafts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_ai_flow_drafts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    objective text,
    trigger_type text,
    tone text,
    language text DEFAULT 'pt-BR'::text,
    cta text,
    data_fields text[] DEFAULT '{}'::text[],
    include_handoff boolean DEFAULT false,
    generated_nodes jsonb DEFAULT '[]'::jsonb,
    generated_edges jsonb DEFAULT '[]'::jsonb,
    suggested_tags text[] DEFAULT '{}'::text[],
    suggested_fields text[] DEFAULT '{}'::text[],
    validation_report jsonb DEFAULT '{}'::jsonb,
    status text DEFAULT 'draft'::text,
    created_at timestamp with time zone DEFAULT now(),
    converted_flow_id uuid
);


--
-- Name: instagram_blocked_users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_blocked_users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    contact_id uuid NOT NULL,
    igsid text,
    username text,
    blocked_by uuid,
    reason text,
    blocked_at timestamp with time zone DEFAULT now(),
    unblocked_at timestamp with time zone,
    is_active boolean DEFAULT true
);


--
-- Name: instagram_channel_capabilities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_channel_capabilities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    channel_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    comments boolean DEFAULT false NOT NULL,
    private_replies boolean DEFAULT false NOT NULL,
    story_reply boolean DEFAULT false NOT NULL,
    story_mention boolean DEFAULT false NOT NULL,
    live_comments boolean DEFAULT false NOT NULL,
    welcome_ads boolean DEFAULT false NOT NULL,
    ice_breakers boolean DEFAULT false NOT NULL,
    persistent_menu boolean DEFAULT false NOT NULL,
    follow_to_dm boolean DEFAULT false NOT NULL,
    share_to_dm boolean DEFAULT false NOT NULL,
    content_publish boolean DEFAULT false NOT NULL,
    insights boolean DEFAULT false NOT NULL,
    moderation boolean DEFAULT false NOT NULL,
    raw_capabilities jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_channel_insights; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_channel_insights (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    insight_date date NOT NULL,
    followers_count integer,
    follows_count integer,
    media_count integer,
    impressions integer DEFAULT 0,
    reach integer DEFAULT 0,
    profile_views integer DEFAULT 0,
    website_clicks integer DEFAULT 0,
    email_contacts integer DEFAULT 0,
    phone_call_clicks integer DEFAULT 0,
    get_directions_clicks integer DEFAULT 0,
    audience_demographics jsonb DEFAULT '{}'::jsonb,
    online_followers jsonb DEFAULT '{}'::jsonb,
    insights_raw jsonb DEFAULT '{}'::jsonb,
    synced_at timestamp with time zone DEFAULT now(),
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: instagram_channels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_channels (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    ig_user_id text NOT NULL,
    instagram_username text,
    access_token_encrypted text NOT NULL,
    token_expires_at timestamp with time zone,
    token_refresh_at timestamp with time zone,
    status public.instagram_channel_status DEFAULT 'disconnected'::public.instagram_channel_status NOT NULL,
    webhook_verified boolean DEFAULT false NOT NULL,
    app_mode text DEFAULT 'development'::text NOT NULL,
    default_locale text DEFAULT 'pt_BR'::text,
    default_timezone text DEFAULT 'America/Sao_Paulo'::text,
    last_sync_at timestamp with time zone,
    last_healthcheck_at timestamp with time zone,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_comment_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_comment_queue (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    ig_comment_id text NOT NULL,
    ig_media_id text,
    parent_comment_id text,
    commenter_igsid text,
    commenter_username text,
    text text,
    is_hidden boolean DEFAULT false,
    is_deleted boolean DEFAULT false,
    moderation_status text DEFAULT 'pending'::text,
    flagged_terms text[],
    replied_publicly boolean DEFAULT false,
    replied_privately boolean DEFAULT false,
    media_type text,
    is_live_comment boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    moderated_at timestamp with time zone,
    moderated_by uuid,
    CONSTRAINT instagram_comment_queue_moderation_status_check CHECK ((moderation_status = ANY (ARRAY['pending'::text, 'approved'::text, 'flagged'::text, 'hidden'::text, 'deleted'::text])))
);


--
-- Name: instagram_comment_replies_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_comment_replies_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    comment_id text NOT NULL,
    reply_type text NOT NULL,
    watchlist_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_contact_pauses; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_contact_pauses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    contact_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    paused_until timestamp with time zone,
    reason text,
    source text DEFAULT 'manual'::text NOT NULL,
    paused_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_contact_tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_contact_tags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    contact_id uuid NOT NULL,
    tag_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_contacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_contacts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    igsid text NOT NULL,
    instagram_username text,
    display_name text,
    profile_pic_url text,
    first_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_user_interaction_at timestamp with time zone,
    standard_window_expires_at timestamp with time zone,
    human_window_expires_at timestamp with time zone,
    is_blocked boolean DEFAULT false NOT NULL,
    source_first_entry text,
    custom_fields jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    email text,
    phone text,
    email_verified boolean DEFAULT false,
    phone_verified boolean DEFAULT false,
    email_consent_at timestamp with time zone,
    phone_consent_at timestamp with time zone,
    email_source text,
    phone_source text
);


--
-- Name: instagram_content; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_content (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    content_type text NOT NULL,
    caption text,
    media_urls text[] DEFAULT '{}'::text[],
    cover_url text,
    status text DEFAULT 'draft'::text,
    scheduled_at timestamp with time zone,
    published_at timestamp with time zone,
    ig_media_id text,
    ig_permalink text,
    error_message text,
    linked_flow_id uuid,
    linked_trigger_type text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT instagram_content_content_type_check CHECK ((content_type = ANY (ARRAY['image'::text, 'video'::text, 'reel'::text, 'carousel'::text]))),
    CONSTRAINT instagram_content_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'scheduled'::text, 'publishing'::text, 'published'::text, 'failed'::text])))
);


--
-- Name: instagram_cta_link_clicks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_cta_link_clicks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    cta_link_id uuid NOT NULL,
    contact_id uuid,
    thread_id uuid,
    message_id uuid,
    clicked_at timestamp with time zone DEFAULT now()
);


--
-- Name: instagram_cta_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_cta_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    label text NOT NULL,
    url text NOT NULL,
    utm_source text,
    utm_medium text,
    utm_campaign text,
    utm_content text,
    ref_key text,
    flow_id uuid,
    version_id uuid,
    node_id text,
    click_count integer DEFAULT 0,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: instagram_data_collection_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_data_collection_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    contact_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    field_name text NOT NULL,
    field_value text NOT NULL,
    source text DEFAULT 'flow'::text NOT NULL,
    flow_id uuid,
    flow_run_id uuid,
    node_id text,
    consent_given boolean DEFAULT false,
    consent_text text,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: instagram_deep_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_deep_links (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    slug text NOT NULL,
    ref_key text NOT NULL,
    flow_id uuid,
    metadata jsonb DEFAULT '{}'::jsonb,
    click_count integer DEFAULT 0 NOT NULL,
    conversation_count integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_event_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_event_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid,
    contact_id uuid,
    thread_id uuid,
    event_type text NOT NULL,
    event_source text,
    provider_object_id text,
    event_time timestamp with time zone DEFAULT now() NOT NULL,
    normalized_payload jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_experimental_executions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_experimental_executions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    contact_id uuid NOT NULL,
    execution_type text NOT NULL,
    config_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_feature_flags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_feature_flags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    feature_key text NOT NULL,
    is_enabled boolean DEFAULT false NOT NULL,
    enabled_at timestamp with time zone,
    enabled_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_flow_edges; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_flow_edges (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    version_id uuid NOT NULL,
    source_node_id uuid NOT NULL,
    target_node_id uuid NOT NULL,
    source_handle text,
    label text,
    condition jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_flow_nodes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_flow_nodes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    version_id uuid NOT NULL,
    node_type text NOT NULL,
    label text,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    position_x double precision DEFAULT 0 NOT NULL,
    position_y double precision DEFAULT 0 NOT NULL,
    is_entry boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_flow_run_steps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_flow_run_steps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    run_id uuid NOT NULL,
    node_id uuid NOT NULL,
    node_type text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    input jsonb,
    output jsonb,
    error_message text,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_flow_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_flow_runs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    flow_id uuid NOT NULL,
    version_id uuid NOT NULL,
    thread_id uuid NOT NULL,
    contact_id uuid NOT NULL,
    trigger_rule_id uuid,
    status text DEFAULT 'running'::text NOT NULL,
    current_node_id uuid,
    context jsonb DEFAULT '{}'::jsonb NOT NULL,
    error_message text,
    paused_by_contact_rule boolean DEFAULT false NOT NULL,
    idempotency_key text,
    started_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_flow_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_flow_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    flow_id uuid NOT NULL,
    version_number integer DEFAULT 1 NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    snapshot jsonb,
    published_at timestamp with time zone,
    published_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_flows; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_flows (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    name text NOT NULL,
    description text,
    status text DEFAULT 'draft'::text NOT NULL,
    live_version_id uuid,
    allow_parallel_runs boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_follow_dm_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_follow_dm_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    welcome_text text,
    delay_seconds integer DEFAULT 5 NOT NULL,
    flow_id uuid,
    once_per_user boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_ice_breakers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_ice_breakers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    text text NOT NULL,
    flow_id uuid,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_media_insights; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_media_insights (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    ig_media_id text NOT NULL,
    media_type text,
    permalink text,
    caption text,
    "timestamp" timestamp with time zone,
    impressions integer DEFAULT 0,
    reach integer DEFAULT 0,
    likes integer DEFAULT 0,
    comments integer DEFAULT 0,
    saves integer DEFAULT 0,
    shares integer DEFAULT 0,
    plays integer DEFAULT 0,
    dm_threads_generated integer DEFAULT 0,
    dm_leads_captured integer DEFAULT 0,
    insights_raw jsonb DEFAULT '{}'::jsonb,
    synced_at timestamp with time zone DEFAULT now(),
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: instagram_media_watchlist; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_media_watchlist (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    media_id text,
    media_type text DEFAULT 'post'::text NOT NULL,
    watch_mode text DEFAULT 'specific'::text NOT NULL,
    keywords_include text[] DEFAULT '{}'::text[],
    keywords_exclude text[] DEFAULT '{}'::text[],
    reply_public_enabled boolean DEFAULT false NOT NULL,
    reply_public_variants text[] DEFAULT '{}'::text[],
    private_reply_enabled boolean DEFAULT false NOT NULL,
    private_reply_flow_id uuid,
    first_comment_only boolean DEFAULT false NOT NULL,
    delay_seconds integer DEFAULT 0,
    round_robin_index integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    dm_message text,
    keyword_responses jsonb DEFAULT '[]'::jsonb,
    rule_name text
);


--
-- Name: instagram_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    thread_id uuid NOT NULL,
    provider_message_id text,
    direction public.instagram_message_direction NOT NULL,
    message_type text DEFAULT 'text'::text NOT NULL,
    text_body text,
    media_url text,
    payload jsonb,
    sent_by_user_id uuid,
    delivery_status public.instagram_delivery_status DEFAULT 'pending'::public.instagram_delivery_status NOT NULL,
    error_code text,
    error_message text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    cta_link_id uuid,
    cta_click_tracked boolean DEFAULT false
);


--
-- Name: instagram_metrics_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_metrics_daily (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    metric_date date NOT NULL,
    inbound_messages integer DEFAULT 0,
    outbound_messages integer DEFAULT 0,
    new_threads integer DEFAULT 0,
    private_replies_sent integer DEFAULT 0,
    flows_started integer DEFAULT 0,
    flows_completed integer DEFAULT 0,
    handoffs_to_human integer DEFAULT 0,
    comment_triggers integer DEFAULT 0,
    story_reply_triggers integer DEFAULT 0,
    story_mention_triggers integer DEFAULT 0,
    live_comment_triggers integer DEFAULT 0,
    ad_entry_triggers integer DEFAULT 0,
    ref_url_entries integer DEFAULT 0,
    send_failures integer DEFAULT 0,
    avg_first_response_seconds numeric,
    avg_human_mode_seconds numeric,
    emails_captured integer DEFAULT 0,
    phones_captured integer DEFAULT 0,
    cta_clicks integer DEFAULT 0,
    pauses_count integer DEFAULT 0,
    flow_metrics jsonb DEFAULT '{}'::jsonb,
    trigger_metrics jsonb DEFAULT '{}'::jsonb,
    operator_metrics jsonb DEFAULT '{}'::jsonb,
    media_metrics jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: instagram_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_outbox (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    thread_id uuid,
    contact_id uuid,
    message_kind text DEFAULT 'text'::text NOT NULL,
    payload jsonb NOT NULL,
    send_after timestamp with time zone DEFAULT now() NOT NULL,
    status public.instagram_outbox_status DEFAULT 'pending'::public.instagram_outbox_status NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    last_attempt_at timestamp with time zone,
    provider_message_id text,
    idempotency_key text NOT NULL,
    error_code text,
    error_message text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    locked_at timestamp with time zone
);


--
-- Name: instagram_persistent_menu_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_persistent_menu_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    label text NOT NULL,
    action_type text DEFAULT 'postback'::text NOT NULL,
    action_payload text,
    flow_id uuid,
    sort_order integer DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_quick_automation_installs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_quick_automation_installs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    template_id uuid NOT NULL,
    flow_id uuid NOT NULL,
    installed_at timestamp with time zone DEFAULT now()
);


--
-- Name: instagram_quick_automation_templates; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_quick_automation_templates (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    slug text NOT NULL,
    name text NOT NULL,
    category text DEFAULT 'growth'::text NOT NULL,
    description text,
    required_capabilities text[] DEFAULT '{}'::text[],
    template_nodes jsonb DEFAULT '[]'::jsonb NOT NULL,
    template_edges jsonb DEFAULT '[]'::jsonb NOT NULL,
    trigger_config jsonb,
    is_active boolean DEFAULT true,
    sort_order integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now()
);


--
-- Name: instagram_share_dm_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_share_dm_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    target_mode text DEFAULT 'all'::text NOT NULL,
    target_media_id text,
    flow_id uuid,
    once_per_user_per_automation boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_tags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    name text NOT NULL,
    color text DEFAULT '#6366f1'::text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: instagram_term_blacklist; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_term_blacklist (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid,
    term text NOT NULL,
    action text DEFAULT 'flag'::text,
    is_active boolean DEFAULT true,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT instagram_term_blacklist_action_check CHECK ((action = ANY (ARRAY['flag'::text, 'hide'::text, 'spam'::text, 'block'::text])))
);


--
-- Name: instagram_threads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_threads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel_id uuid NOT NULL,
    contact_id uuid NOT NULL,
    provider_thread_id text,
    thread_status public.instagram_thread_status DEFAULT 'open'::public.instagram_thread_status NOT NULL,
    current_mode text DEFAULT 'bot'::text NOT NULL,
    assigned_user_id uuid,
    entrypoint_type text,
    entrypoint_ref text,
    last_message_preview text,
    last_message_at timestamp with time zone,
    closed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    automations_paused_until timestamp with time zone,
    automation_pause_reason text,
    automation_pause_source text,
    is_spam boolean DEFAULT false,
    spam_marked_at timestamp with time zone,
    spam_marked_by uuid
);


--
-- Name: instagram_trigger_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_trigger_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    flow_id uuid NOT NULL,
    trigger_type text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    environment text DEFAULT 'production'::text NOT NULL,
    throttle_mode text DEFAULT 'always'::text NOT NULL,
    keywords text[],
    keyword_match_mode text DEFAULT 'exact'::text,
    tag_filter_ids uuid[],
    time_filter jsonb,
    timeout_seconds integer,
    config jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    instagram_integration_id uuid
);


--
-- Name: instagram_webhook_deliveries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.instagram_webhook_deliveries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid,
    channel_id uuid,
    provider_delivery_key text,
    event_hash text,
    signature_valid boolean,
    payload jsonb NOT NULL,
    processed boolean DEFAULT false NOT NULL,
    processed_at timestamp with time zone,
    parse_status text DEFAULT 'pending'::text,
    error_message text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    locked_at timestamp with time zone
);


--
-- Name: integrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.integrations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    type text NOT NULL,
    api_key text,
    status text DEFAULT 'pending'::text NOT NULL,
    last_sync_at timestamp with time zone,
    error_message text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    tenant_id uuid,
    last_orders_sync_at timestamp with time zone,
    last_customers_sync_at timestamp with time zone,
    last_products_sync_at timestamp with time zone,
    initial_sync_completed boolean DEFAULT false,
    bling_store_ids integer[],
    auto_sync_enabled boolean DEFAULT true,
    auto_sync_interval_minutes integer DEFAULT 5,
    auto_sync_orders boolean DEFAULT true,
    auto_sync_customers boolean DEFAULT true,
    auto_sync_products boolean DEFAULT true,
    auto_sync_coupons boolean DEFAULT true,
    auto_sync_shipments boolean DEFAULT true,
    last_auto_sync_at timestamp with time zone,
    auto_sync_orders_interval integer DEFAULT 5,
    auto_sync_customers_interval integer DEFAULT 5,
    auto_sync_products_interval integer DEFAULT 5,
    auto_sync_coupons_interval integer DEFAULT 5,
    auto_sync_shipments_interval integer DEFAULT 5,
    last_sync_orders_at timestamp with time zone,
    last_sync_customers_at timestamp with time zone,
    last_sync_products_at timestamp with time zone,
    last_sync_coupons_at timestamp with time zone,
    last_sync_shipments_at timestamp with time zone,
    store_integration_id uuid,
    bling_product_store_id bigint
);

ALTER TABLE ONLY public.integrations REPLICA IDENTITY FULL;


--
-- Name: kanban_columns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.kanban_columns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    color text DEFAULT 'bg-blue-500'::text NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    is_default_for_new boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: leads; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.leads (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    contact_id uuid,
    conversation_id uuid,
    integration_id uuid,
    name text,
    phone text,
    email text,
    source text DEFAULT 'receptionist'::text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: li_abandonment_campaigns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_abandonment_campaigns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    li_campaign_id bigint NOT NULL,
    automation_id integer NOT NULL,
    kind text NOT NULL,
    rule_id bigint,
    li_status text,
    value numeric DEFAULT 0 NOT NULL,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    product_ids bigint[] DEFAULT '{}'::bigint[] NOT NULL,
    recipient_email text,
    recipient_name text,
    recipient_phone text,
    client_id bigint,
    event_at timestamp with time zone,
    li_last_sent_at timestamp with time zone,
    cart_json jsonb,
    details_fetched_at timestamp with time zone,
    captured_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    gone_at timestamp with time zone,
    flow_status text DEFAULT 'open'::text NOT NULL,
    recovered_at timestamp with time zone,
    recovered_order_id uuid,
    recovered_total numeric,
    recovered_via text,
    native_optout_at timestamp with time zone,
    released_at timestamp with time zone,
    excluded_reason text,
    CONSTRAINT li_abandonment_campaigns_excluded_reason_check CHECK (((excluded_reason IS NULL) OR (excluded_reason = ANY (ARRAY['recent_contact'::text, 'bought'::text])))),
    CONSTRAINT li_abandonment_campaigns_flow_status_check CHECK ((flow_status = ANY (ARRAY['open'::text, 'recovered'::text, 'expired'::text, 'excluded'::text, 'done'::text]))),
    CONSTRAINT li_abandonment_campaigns_kind_check CHECK ((kind = ANY (ARRAY['cart'::text, 'browse'::text, 'order'::text, 'welcome'::text]))),
    CONSTRAINT li_abandonment_campaigns_recovered_via_check CHECK (((recovered_via IS NULL) OR (recovered_via = ANY (ARRAY['ours'::text, 'other'::text]))))
);

ALTER TABLE ONLY public.li_abandonment_campaigns REPLICA IDENTITY FULL;


--
-- Name: li_customers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_customers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    loja_integrada_customer_id integer NOT NULL,
    name text NOT NULL,
    email text,
    phone text,
    doc text,
    address_json jsonb,
    raw_json jsonb,
    updated_at_remote timestamp with time zone,
    updated_at_local timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.li_customers REPLICA IDENTITY FULL;


--
-- Name: li_grade_variations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_grade_variations (
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    variation_id bigint NOT NULL,
    grade_id bigint NOT NULL,
    grade_name text NOT NULL,
    name text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: li_group_job_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_group_job_items (
    job_id uuid NOT NULL,
    li_customer_id bigint NOT NULL,
    tenant_id uuid NOT NULL,
    email text,
    previous_group text,
    new_group text,
    status text DEFAULT 'pending'::text NOT NULL,
    error text,
    done_at timestamp with time zone,
    CONSTRAINT li_group_job_items_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'done'::text, 'failed'::text, 'skipped'::text])))
);


--
-- Name: li_group_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_group_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    label text NOT NULL,
    target_group text,
    status text DEFAULT 'running'::text NOT NULL,
    total integer DEFAULT 0 NOT NULL,
    done integer DEFAULT 0 NOT NULL,
    failed integer DEFAULT 0 NOT NULL,
    skipped integer DEFAULT 0 NOT NULL,
    undo_of uuid,
    undone_at timestamp with time zone,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    CONSTRAINT li_group_jobs_status_check CHECK ((status = ANY (ARRAY['running'::text, 'done'::text, 'cancelled'::text])))
);


--
-- Name: li_marketing_outbox; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_marketing_outbox (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    kind text NOT NULL,
    payload jsonb NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    done_at timestamp with time zone,
    CONSTRAINT li_marketing_outbox_kind_check CHECK ((kind = ANY (ARRAY['unsubscribe'::text, 'newsletter_subscribe'::text]))),
    CONSTRAINT li_marketing_outbox_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'done'::text, 'failed'::text])))
);


--
-- Name: li_marketing_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_marketing_settings (
    tenant_id uuid NOT NULL,
    sync_unsubscribes boolean DEFAULT true NOT NULL,
    waitlist_alert boolean DEFAULT true NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: li_native_toggle_log; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_native_toggle_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    user_id uuid,
    toggle_key text NOT NULL,
    from_state boolean,
    to_state boolean NOT NULL,
    snapshot jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: li_newsletter_scan_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_newsletter_scan_state (
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    total integer DEFAULT 0 NOT NULL,
    scan_no integer DEFAULT 0 NOT NULL,
    next_offset integer DEFAULT 0 NOT NULL,
    scanning boolean DEFAULT false NOT NULL,
    baseline_done boolean DEFAULT false NOT NULL,
    last_full_scan_at timestamp with time zone,
    last_check_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: li_newsletter_subscribers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_newsletter_subscribers (
    integration_id uuid NOT NULL,
    li_id bigint NOT NULL,
    tenant_id uuid NOT NULL,
    email text NOT NULL,
    is_baseline boolean DEFAULT false NOT NULL,
    is_customer boolean DEFAULT false NOT NULL,
    first_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_scan integer DEFAULT 0 NOT NULL,
    removed_at timestamp with time zone
);


--
-- Name: li_order_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_order_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    loja_integrada_product_id integer,
    sku text,
    name text NOT NULL,
    qty integer DEFAULT 1 NOT NULL,
    price numeric,
    raw_json jsonb
);


--
-- Name: li_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    loja_integrada_order_id integer NOT NULL,
    order_number text NOT NULL,
    status_id integer,
    status_name text,
    customer_id uuid,
    totals_json jsonb,
    shipping_json jsonb,
    payment_json jsonb,
    items_json jsonb,
    created_at_remote timestamp with time zone,
    updated_at_remote timestamp with time zone,
    raw_json jsonb,
    updated_at_local timestamp with time zone DEFAULT now() NOT NULL,
    last_status_check_at timestamp with time zone
);

ALTER TABLE ONLY public.li_orders REPLICA IDENTITY FULL;


--
-- Name: li_products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    loja_integrada_product_id integer NOT NULL,
    sku text,
    name text NOT NULL,
    price numeric,
    promotional_price numeric,
    cost_price numeric,
    stock integer,
    stock_managed boolean DEFAULT false,
    active boolean DEFAULT true,
    variations_json jsonb,
    image_url text,
    raw_json jsonb,
    updated_at_remote timestamp with time zone,
    updated_at_local timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.li_products REPLICA IDENTITY FULL;


--
-- Name: li_sync_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_sync_state (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    entity_type text NOT NULL,
    last_cursor text,
    last_synced_at timestamp with time zone,
    records_synced integer DEFAULT 0,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    last_offset integer DEFAULT 0,
    total_count integer
);


--
-- Name: li_waitlist_snapshots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_waitlist_snapshots (
    integration_id uuid NOT NULL,
    snapshot_date date NOT NULL,
    product_id bigint NOT NULL,
    tenant_id uuid NOT NULL,
    parent_id bigint,
    sku text,
    name text,
    subscribers integer DEFAULT 0 NOT NULL,
    stock integer
);


--
-- Name: li_webhook_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.li_webhook_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid,
    tenant_id uuid,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    event_type text NOT NULL,
    resource_type text NOT NULL,
    resource_id text,
    payload_json jsonb,
    processed_at timestamp with time zone,
    status text DEFAULT 'received'::text NOT NULL,
    error text,
    dedupe_key text NOT NULL,
    retry_count integer DEFAULT 0 NOT NULL
);


--
-- Name: loyalty_points; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.loyalty_points (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    customer_external_id text NOT NULL,
    customer_name text,
    customer_phone text,
    points integer NOT NULL,
    type text NOT NULL,
    description text,
    order_id text,
    coupon_code text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT loyalty_points_type_check CHECK ((type = ANY (ARRAY['earn'::text, 'redeem'::text, 'bonus'::text, 'expire'::text])))
);


--
-- Name: loyalty_programs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.loyalty_programs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    name text DEFAULT 'Programa de Pontos'::text NOT NULL,
    points_per_brl numeric(10,2) DEFAULT 1.00 NOT NULL,
    min_points_redeem integer DEFAULT 100 NOT NULL,
    points_to_brl numeric(10,4) DEFAULT 0.01 NOT NULL,
    champion_multiplier numeric(4,2) DEFAULT 2.00 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    notify_via_whatsapp boolean DEFAULT false NOT NULL,
    whatsapp_integration_id uuid,
    notification_template_earn text DEFAULT 'Olá {{cliente_primeiro_nome}}! Você ganhou {{pontos}} pontos no programa de fidelidade. Total acumulado: {{total_pontos}} pontos. 🎉'::text NOT NULL,
    notification_template_redeem text DEFAULT 'Seu cupom {{cupom_codigo}} foi gerado com {{pontos}} pontos resgatados. Use até {{validade}}. 🎁'::text NOT NULL
);


--
-- Name: me_auto_sync_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.me_auto_sync_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    sync_type text DEFAULT 'shipments'::text NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    interval_minutes integer DEFAULT 30 NOT NULL,
    last_sync_at timestamp with time zone,
    next_sync_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: me_shipments; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.me_shipments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    me_id text NOT NULL,
    order_id uuid,
    order_number text,
    protocol text,
    tracking_code text,
    service_name text,
    carrier text,
    status text DEFAULT 'pending'::text,
    price numeric(10,2),
    discount numeric(10,2),
    insurance_value numeric(10,2),
    format text,
    weight numeric(10,3),
    width integer,
    height integer,
    length integer,
    receipt boolean DEFAULT false,
    own_hand boolean DEFAULT false,
    collect boolean DEFAULT false,
    from_address jsonb,
    to_address jsonb,
    tracking_events jsonb DEFAULT '[]'::jsonb,
    last_tracking_at timestamp with time zone,
    posted_at timestamp with time zone,
    delivered_at timestamp with time zone,
    canceled_at timestamp with time zone,
    expired_at timestamp with time zone,
    raw_data jsonb,
    synced_at timestamp with time zone DEFAULT now(),
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    invoice jsonb,
    volumes jsonb,
    tags jsonb,
    authorization_code text,
    quote numeric,
    products jsonb,
    paid_at timestamp with time zone,
    generated_at timestamp with time zone,
    print_url text,
    preview_url text,
    delivery_min integer,
    delivery_max integer,
    estimated_delivery_at timestamp with time zone,
    sender_name text,
    receiver_name text,
    receiver_phone text,
    receiver_city text,
    receiver_state text,
    receiver_address jsonb,
    dimensions jsonb,
    last_sync_at timestamp with time zone DEFAULT now(),
    external_order_number text,
    li_order_id uuid,
    sender_document text,
    sender_email text,
    sender_phone text,
    receiver_email text,
    receiver_document text,
    receiver_note text,
    agency_name text,
    agency_address jsonb,
    cte_key text,
    contract text,
    billed_weight numeric,
    non_commercial boolean DEFAULT false,
    conciliation jsonb,
    additional_info jsonb,
    service_details jsonb,
    financial_details jsonb,
    integration_id uuid,
    bling_order_id uuid
);

ALTER TABLE ONLY public.me_shipments REPLICA IDENTITY FULL;


--
-- Name: me_sync_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.me_sync_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid,
    status text DEFAULT 'pending'::text NOT NULL,
    current_page integer DEFAULT 1,
    total_pages integer,
    items_saved integer DEFAULT 0,
    items_total integer,
    items_linked integer DEFAULT 0,
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    error_message text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    cursor_data jsonb DEFAULT '{}'::jsonb
);

ALTER TABLE ONLY public.me_sync_jobs REPLICA IDENTITY FULL;


--
-- Name: melhor_envio_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.melhor_envio_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    access_token text NOT NULL,
    refresh_token text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    user_id text,
    user_name text,
    user_email text,
    environment text DEFAULT 'production'::text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    access_token_encrypted text,
    refresh_token_encrypted text
);


--
-- Name: member_permissions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_permissions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    team_member_id uuid NOT NULL,
    permission public.module_permission NOT NULL,
    can_view boolean DEFAULT true NOT NULL,
    can_edit boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: message_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.message_queue (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    channel text NOT NULL,
    recipient text NOT NULL,
    message_content text NOT NULL,
    subject text,
    html_content text,
    whatsapp_integration_id uuid,
    email_integration_id uuid,
    status text DEFAULT 'pending'::text NOT NULL,
    retry_count integer DEFAULT 0 NOT NULL,
    max_retries integer DEFAULT 3 NOT NULL,
    next_retry_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    reference_type text,
    reference_id uuid,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    sent_at timestamp with time zone,
    CONSTRAINT message_queue_channel_check CHECK ((channel = ANY (ARRAY['whatsapp'::text, 'email'::text]))),
    CONSTRAINT message_queue_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'sent'::text, 'failed'::text, 'cancelled'::text])))
);


--
-- Name: messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    conversation_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    chatwoot_message_id integer,
    sender_type character varying(20) NOT NULL,
    sender_id uuid,
    content text NOT NULL,
    content_type character varying(20) DEFAULT 'text'::character varying NOT NULL,
    media_url text,
    metadata jsonb DEFAULT '{}'::jsonb,
    status character varying(20) DEFAULT 'sent'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    direction text DEFAULT 'inbound'::text NOT NULL,
    provider_message_id text,
    error_json jsonb,
    type text DEFAULT 'text'::text NOT NULL,
    CONSTRAINT messages_direction_check CHECK ((direction = ANY (ARRAY['inbound'::text, 'outbound'::text, 'internal_note'::text, 'system'::text]))),
    CONSTRAINT messages_type_check CHECK ((type = ANY (ARRAY['text'::text, 'image'::text, 'audio'::text, 'video'::text, 'file'::text, 'interactive'::text])))
);

ALTER TABLE ONLY public.messages REPLICA IDENTITY FULL;


--
-- Name: notification_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notification_settings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    sound_enabled boolean DEFAULT true NOT NULL,
    sound_volume numeric(3,2) DEFAULT 0.5,
    desktop_notifications boolean DEFAULT true NOT NULL,
    new_message_sound text DEFAULT 'default'::text,
    new_conversation_sound text DEFAULT 'default'::text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: nuvemshop_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.nuvemshop_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    created_by_user_id uuid,
    store_id bigint NOT NULL,
    store_name text,
    store_url text,
    store_country text,
    store_email text,
    scope text,
    access_token text DEFAULT ''::text,
    access_token_encrypted text,
    status text DEFAULT 'connected'::text NOT NULL,
    last_error text,
    metadata jsonb DEFAULT '{}'::jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: nuvemshop_customers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.nuvemshop_customers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    nuvemshop_customer_id bigint NOT NULL,
    name text,
    email text,
    phone text,
    doc text,
    address_json jsonb,
    total_spent numeric(14,2),
    total_orders integer,
    raw_json jsonb,
    updated_at_remote timestamp with time zone,
    updated_at_local timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.nuvemshop_customers REPLICA IDENTITY FULL;


--
-- Name: nuvemshop_lgpd_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.nuvemshop_lgpd_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid,
    tenant_id uuid,
    event_type text NOT NULL,
    store_id bigint,
    customer_id bigint,
    orders_to_redact jsonb,
    payload_json jsonb NOT NULL,
    hmac_valid boolean,
    status text DEFAULT 'received'::text NOT NULL,
    processed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: nuvemshop_order_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.nuvemshop_order_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    order_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    nuvemshop_product_id bigint,
    nuvemshop_variant_id bigint,
    sku text,
    name text,
    qty integer,
    price numeric(14,2),
    raw_json jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: nuvemshop_orders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.nuvemshop_orders (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    nuvemshop_order_id bigint NOT NULL,
    order_number text,
    status text,
    payment_status text,
    shipping_status text,
    customer_id uuid,
    totals_json jsonb,
    shipping_json jsonb,
    payment_json jsonb,
    items_json jsonb,
    raw_json jsonb,
    created_at_remote timestamp with time zone,
    updated_at_remote timestamp with time zone,
    updated_at_local timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.nuvemshop_orders REPLICA IDENTITY FULL;


--
-- Name: nuvemshop_products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.nuvemshop_products (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    nuvemshop_product_id bigint NOT NULL,
    sku text,
    name text,
    handle text,
    description text,
    price numeric(14,2),
    promotional_price numeric(14,2),
    cost_price numeric(14,2),
    stock integer,
    stock_managed boolean DEFAULT false,
    active boolean DEFAULT true,
    variations_json jsonb,
    image_url text,
    raw_json jsonb,
    updated_at_remote timestamp with time zone,
    updated_at_local timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.nuvemshop_products REPLICA IDENTITY FULL;


--
-- Name: nuvemshop_sync_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.nuvemshop_sync_state (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    entity_type text NOT NULL,
    last_synced_at timestamp with time zone,
    last_page integer DEFAULT 0,
    records_synced integer DEFAULT 0,
    total_count integer,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.nuvemshop_sync_state REPLICA IDENTITY FULL;


--
-- Name: nuvemshop_webhook_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.nuvemshop_webhook_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    integration_id uuid,
    tenant_id uuid,
    event text NOT NULL,
    store_id bigint,
    resource_id text,
    payload_json jsonb,
    status text DEFAULT 'received'::text NOT NULL,
    error text,
    retry_count integer DEFAULT 0,
    dedupe_key text,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    processed_at timestamp with time zone
);


--
-- Name: oauth_states; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.oauth_states (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    state text NOT NULL,
    tenant_id uuid NOT NULL,
    user_id uuid NOT NULL,
    provider text DEFAULT 'meta'::text NOT NULL,
    redirect_path text DEFAULT '/integrations'::text,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    frontend_url text,
    metadata jsonb DEFAULT '{}'::jsonb
);


--
-- Name: order_notification_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_notification_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text DEFAULT 'Notificação de Pedido'::text NOT NULL,
    integration_id uuid,
    whatsapp_integration_id uuid,
    email_integration_id uuid,
    send_via_whatsapp boolean DEFAULT true,
    send_via_email boolean DEFAULT false,
    is_active boolean DEFAULT true,
    tokens_per_execution integer DEFAULT 1,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    send_window_enabled boolean DEFAULT true NOT NULL,
    send_window_start smallint DEFAULT 8 NOT NULL,
    send_window_end smallint DEFAULT 21 NOT NULL,
    payment_codes text[],
    CONSTRAINT order_notification_configs_window_chk CHECK ((((send_window_start >= 0) AND (send_window_start <= 23)) AND ((send_window_end >= 1) AND (send_window_end <= 24)) AND (send_window_start < send_window_end)))
);


--
-- Name: order_notification_executions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_notification_executions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    config_id uuid,
    rule_id uuid,
    order_id text NOT NULL,
    order_number text,
    customer_phone text,
    customer_email text,
    status_name text,
    message_sent text,
    channel text DEFAULT 'whatsapp'::text,
    status text DEFAULT 'pending'::text,
    error_message text,
    tokens_used integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    kind text DEFAULT 'primary'::text NOT NULL
);


--
-- Name: order_notification_status_rules; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.order_notification_status_rules (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    config_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    status_name text NOT NULL,
    status_id integer,
    is_enabled boolean DEFAULT true,
    message_template text NOT NULL,
    email_subject text,
    email_body text,
    delay_minutes integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    followup_enabled boolean DEFAULT false NOT NULL,
    followup_delay_minutes integer DEFAULT 0 NOT NULL,
    followup_template text
);


--
-- Name: outbound_queue; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.outbound_queue (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    message_id uuid,
    channel_id uuid NOT NULL,
    to_phone_e164 text NOT NULL,
    payload_json jsonb NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    next_retry_at timestamp with time zone DEFAULT now() NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    locked_at timestamp with time zone,
    CONSTRAINT outbound_queue_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'sent'::text, 'failed'::text, 'dead'::text])))
);


--
-- Name: presale_pages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.presale_pages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid,
    slug text NOT NULL,
    title text NOT NULL,
    whatsapp_group_url text,
    li_group_id integer,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    mode text DEFAULT 'group'::text NOT NULL,
    sheet_url text,
    meta_pixel_id text,
    meta_capi_token_encrypted text,
    meta_test_event_code text,
    CONSTRAINT presale_pages_meta_pixel_check CHECK (((meta_pixel_id IS NULL) OR (meta_pixel_id ~ '^[0-9]{10,20}$'::text))),
    CONSTRAINT presale_pages_meta_test_event_code_check CHECK (((meta_test_event_code IS NULL) OR (meta_test_event_code ~ '^[A-Za-z0-9]{3,20}$'::text))),
    CONSTRAINT presale_pages_mode_check CHECK ((mode = ANY (ARRAY['group'::text, 'register'::text]))),
    CONSTRAINT presale_pages_sheet_url_check CHECK (((sheet_url IS NULL) OR (sheet_url ~ '^https://script\.google\.com/macros/s/[A-Za-z0-9_-]+/exec$'::text))),
    CONSTRAINT presale_pages_slug_check CHECK ((slug ~ '^[a-z0-9-]{3,40}$'::text)),
    CONSTRAINT presale_pages_whatsapp_group_url_check CHECK ((whatsapp_group_url ~ '^https://chat\.whatsapp\.com/'::text))
);


--
-- Name: presale_signups; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.presale_signups (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    page_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    phone text NOT NULL,
    birth_date date,
    address jsonb DEFAULT '{}'::jsonb NOT NULL,
    accepts_newsletter boolean DEFAULT false NOT NULL,
    li_customer_id bigint,
    li_status text DEFAULT 'pending'::text NOT NULL,
    li_error text,
    attempts integer DEFAULT 1 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    cpf text,
    shirt_size text,
    pants_size text,
    shoe_size text,
    sheet_status text,
    sheet_error text,
    bling_contact_id bigint,
    bling_status text,
    bling_error text,
    meta_event_id text,
    meta_capi_status text,
    meta_capi_error text,
    CONSTRAINT presale_signups_bling_status_check CHECK (((bling_status IS NULL) OR (bling_status = ANY (ARRAY['created'::text, 'existing'::text, 'failed'::text])))),
    CONSTRAINT presale_signups_li_status_check CHECK ((li_status = ANY (ARRAY['pending'::text, 'created'::text, 'existing'::text, 'failed'::text, 'skipped'::text]))),
    CONSTRAINT presale_signups_meta_capi_status_check CHECK (((meta_capi_status IS NULL) OR (meta_capi_status = ANY (ARRAY['sent'::text, 'failed'::text])))),
    CONSTRAINT presale_signups_sheet_status_check CHECK (((sheet_status IS NULL) OR (sheet_status = ANY (ARRAY['sent'::text, 'failed'::text]))))
);


--
-- Name: profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profiles (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    company_name text,
    avatar_url text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    owner_name text,
    notification_prefs jsonb DEFAULT '{"sound": true, "events": {"low_stock": true, "new_order": true, "rfm_alert": true, "sync_error": true, "new_message": true, "campaign_complete": true}, "enabled": true}'::jsonb,
    onboarding_completed boolean DEFAULT false,
    checklist_dismissed boolean DEFAULT false,
    active_tenant_id uuid
);


--
-- Name: profit_fixed_costs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profit_fixed_costs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    category text DEFAULT 'outros'::text NOT NULL,
    amount numeric(12,2) NOT NULL,
    recurring boolean DEFAULT true NOT NULL,
    starts_on date NOT NULL,
    ends_on date,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    CONSTRAINT ck_profit_fixed_costs_one_off CHECK ((recurring OR (ends_on = starts_on))),
    CONSTRAINT profit_fixed_costs_amount_check CHECK (((amount >= (0)::numeric) AND (amount < (100000000)::numeric))),
    CONSTRAINT profit_fixed_costs_category_check CHECK ((category = ANY (ARRAY['aluguel'::text, 'energia'::text, 'internet'::text, 'plano_loja'::text, 'sistemas'::text, 'marketing'::text, 'pessoal'::text, 'contador'::text, 'impostos'::text, 'embalagens'::text, 'outros'::text]))),
    CONSTRAINT profit_fixed_costs_check CHECK (((ends_on IS NULL) OR ((EXTRACT(day FROM ends_on) = (1)::numeric) AND (ends_on >= starts_on)))),
    CONSTRAINT profit_fixed_costs_name_check CHECK (((length(btrim(name)) >= 1) AND (length(btrim(name)) <= 80))),
    CONSTRAINT profit_fixed_costs_starts_on_check CHECK ((EXTRACT(day FROM starts_on) = (1)::numeric))
);


--
-- Name: profit_payment_fees; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profit_payment_fees (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    source text NOT NULL,
    method_code text NOT NULL,
    method_name text,
    fee_percent numeric(6,3) DEFAULT 0 NOT NULL,
    fee_fixed numeric(12,2) DEFAULT 0 NOT NULL,
    installment_percent numeric(6,3) DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT profit_payment_fees_fee_fixed_check CHECK ((fee_fixed >= (0)::numeric)),
    CONSTRAINT profit_payment_fees_fee_percent_check CHECK (((fee_percent >= (0)::numeric) AND (fee_percent <= (100)::numeric))),
    CONSTRAINT profit_payment_fees_installment_percent_check CHECK (((installment_percent >= (0)::numeric) AND (installment_percent <= (100)::numeric))),
    CONSTRAINT profit_payment_fees_method_code_check CHECK (((length(method_code) >= 1) AND (length(method_code) <= 120))),
    CONSTRAINT profit_payment_fees_source_check CHECK ((source = ANY (ARRAY['li'::text, 'bling'::text])))
);


--
-- Name: profit_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profit_settings (
    tenant_id uuid NOT NULL,
    tax_percent numeric(6,3) DEFAULT 0 NOT NULL,
    platform_fee_percent numeric(6,3) DEFAULT 0 NOT NULL,
    packaging_cost numeric(12,2) DEFAULT 0 NOT NULL,
    free_shipping_cost numeric(12,2) DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT profit_settings_free_shipping_cost_check CHECK ((free_shipping_cost >= (0)::numeric)),
    CONSTRAINT profit_settings_packaging_cost_check CHECK ((packaging_cost >= (0)::numeric)),
    CONSTRAINT profit_settings_platform_fee_percent_check CHECK (((platform_fee_percent >= (0)::numeric) AND (platform_fee_percent <= (100)::numeric))),
    CONSTRAINT profit_settings_tax_percent_check CHECK (((tax_percent >= (0)::numeric) AND (tax_percent <= (100)::numeric)))
);


--
-- Name: profit_shipping_costs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.profit_shipping_costs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    source text NOT NULL,
    method_code text NOT NULL,
    method_name text,
    cost_per_shipment numeric(12,2) NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT profit_shipping_costs_cost_per_shipment_check CHECK ((cost_per_shipment >= (0)::numeric)),
    CONSTRAINT profit_shipping_costs_method_code_check CHECK (((length(method_code) >= 1) AND (length(method_code) <= 120))),
    CONSTRAINT profit_shipping_costs_source_check CHECK ((source = ANY (ARRAY['li'::text, 'bling'::text])))
);


--
-- Name: public_rate_limits; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.public_rate_limits (
    bucket text NOT NULL,
    window_start timestamp with time zone NOT NULL,
    hits integer DEFAULT 0 NOT NULL
);


--
-- Name: push_outbox_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.push_outbox ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.push_outbox_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: push_subscriptions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.push_subscriptions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    endpoint text NOT NULL,
    p256dh text NOT NULL,
    auth text NOT NULL,
    user_agent text,
    notify_sales boolean DEFAULT true NOT NULL,
    notify_attendance boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    last_success_at timestamp with time zone,
    last_error text,
    failure_count integer DEFAULT 0 NOT NULL,
    CONSTRAINT ck_push_subscriptions_endpoint CHECK (((endpoint ~ '^https://(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+(\.[a-z0-9-]+)*\.notify\.windows\.com)/'::text) AND (length(endpoint) <= 1024))),
    CONSTRAINT ck_push_subscriptions_keys CHECK (((p256dh ~ '^[A-Za-z0-9_-]{80,100}={0,2}$'::text) AND (auth ~ '^[A-Za-z0-9_-]{16,44}={0,2}$'::text)))
);


--
-- Name: quick_replies; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.quick_replies (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    title text NOT NULL,
    content text NOT NULL,
    category text,
    shortcut text,
    usage_count integer DEFAULT 0,
    is_favorite boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);


--
-- Name: reactivation_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reactivation_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text DEFAULT 'Reativação de Clientes'::text NOT NULL,
    integration_id uuid,
    whatsapp_integration_id uuid,
    inactivity_days integer DEFAULT 30 NOT NULL,
    coupon_discount_percent numeric DEFAULT 10 NOT NULL,
    coupon_duration_days integer DEFAULT 7 NOT NULL,
    message_template text DEFAULT 'Olá {nome}! Sentimos sua falta 💜 Aqui está um cupom de {desconto}% para sua próxima compra: {cupom}. Válido por {dias} dias!'::text NOT NULL,
    is_active boolean DEFAULT false,
    activated_at timestamp with time zone,
    tokens_per_execution integer DEFAULT 5 NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    resend_interval_days integer DEFAULT 0,
    max_cycles integer DEFAULT 0 NOT NULL
);


--
-- Name: reactivation_cycle_steps; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reactivation_cycle_steps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    config_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    step_number integer DEFAULT 1 NOT NULL,
    delay_days integer DEFAULT 7 NOT NULL,
    message_template text DEFAULT ''::text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    use_custom_coupon boolean DEFAULT false NOT NULL,
    coupon_discount_percent integer,
    coupon_duration_days integer
);


--
-- Name: reactivation_executions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reactivation_executions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    config_id uuid,
    customer_name text,
    customer_phone text,
    customer_email text,
    coupon_code text,
    last_order_date timestamp with time zone,
    days_inactive integer,
    status text DEFAULT 'pending'::text,
    error_message text,
    tokens_used integer,
    created_at timestamp with time zone DEFAULT now(),
    cycle_step integer DEFAULT 1,
    customer_key text,
    attempt_no integer
);


--
-- Name: receptionist_configs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.receptionist_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text DEFAULT 'Recepcionista Virtual'::text NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    welcome_message text DEFAULT 'Olá! 👋 Bem-vindo(a)! Como posso ajudá-lo(a) hoje?'::text NOT NULL,
    menu_format text DEFAULT 'buttons'::text NOT NULL,
    list_title text DEFAULT 'Escolha uma opção'::text,
    list_button_text text DEFAULT 'Ver opções'::text,
    menu_options jsonb DEFAULT '[{"id": "1", "label": "Falar com atendente", "action_type": "transfer_to_human"}]'::jsonb NOT NULL,
    menu_trigger_keywords jsonb DEFAULT '["menu", "opções", "opcoes"]'::jsonb NOT NULL,
    human_handoff_message text DEFAULT 'Entendido! Vou transferir você para um de nossos atendentes. Aguarde um momento, por favor.'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    target_column_id uuid,
    lead_capture_enabled boolean DEFAULT false,
    lead_capture_name_message text DEFAULT 'Para um melhor atendimento, qual é o seu nome? 😊'::text,
    lead_capture_phone_message text DEFAULT 'Obrigado, {nome}! Agora me informe seu número de telefone com DDD:'::text,
    lead_capture_success_message text DEFAULT 'Perfeito, {nome}! Seus dados foram salvos. Agora vamos ao seu atendimento...'::text,
    CONSTRAINT receptionist_configs_menu_format_check CHECK ((menu_format = ANY (ARRAY['buttons'::text, 'list'::text])))
);


--
-- Name: rfm_alerts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rfm_alerts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    alert_type text NOT NULL,
    title text NOT NULL,
    description text NOT NULL,
    severity text DEFAULT 'warning'::text NOT NULL,
    reference_date text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb,
    is_read boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: rfm_audience_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rfm_audience_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    audience_id uuid NOT NULL,
    snapshot_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: rfm_audiences; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rfm_audiences (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    name text NOT NULL,
    description text,
    rules jsonb DEFAULT '{}'::jsonb NOT NULL,
    member_count integer DEFAULT 0 NOT NULL,
    total_revenue numeric DEFAULT 0 NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    last_calculated_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: rfm_history_daily; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rfm_history_daily (
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    reference_date date NOT NULL,
    segment_name text NOT NULL,
    customers integer DEFAULT 0 NOT NULL,
    repeat_customers integer DEFAULT 0 NOT NULL,
    revenue numeric DEFAULT 0 NOT NULL
);


--
-- Name: rfm_segment_changes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rfm_segment_changes (
    id bigint NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid NOT NULL,
    customer_id text NOT NULL,
    from_segment text NOT NULL,
    to_segment text NOT NULL,
    revenue_total numeric DEFAULT 0 NOT NULL,
    changed_on date NOT NULL,
    direction text,
    CONSTRAINT rfm_segment_changes_direction_check CHECK (((direction IS NULL) OR (direction = ANY (ARRAY['up'::text, 'down'::text]))))
);


--
-- Name: rfm_segment_changes_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

ALTER TABLE public.rfm_segment_changes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.rfm_segment_changes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);


--
-- Name: rfm_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.rfm_settings (
    integration_id uuid NOT NULL,
    tenant_id uuid NOT NULL,
    window_months smallint DEFAULT 24 NOT NULL,
    recency_mode text DEFAULT 'auto'::text NOT NULL,
    recency_custom integer[],
    frequency_custom integer[],
    monetary_mode text DEFAULT 'auto'::text NOT NULL,
    monetary_custom numeric[],
    effective jsonb,
    rules_version integer DEFAULT 2 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid,
    CONSTRAINT rfm_settings_frequency_custom_check CHECK (((frequency_custom IS NULL) OR (cardinality(frequency_custom) = 4))),
    CONSTRAINT rfm_settings_monetary_custom_check CHECK (((monetary_custom IS NULL) OR (cardinality(monetary_custom) = 4))),
    CONSTRAINT rfm_settings_monetary_mode_check CHECK ((monetary_mode = ANY (ARRAY['auto'::text, 'custom'::text]))),
    CONSTRAINT rfm_settings_recency_custom_check CHECK (((recency_custom IS NULL) OR (cardinality(recency_custom) = 4))),
    CONSTRAINT rfm_settings_recency_mode_check CHECK ((recency_mode = ANY (ARRAY['auto'::text, 'rapido'::text, 'medio'::text, 'longo'::text, 'custom'::text]))),
    CONSTRAINT rfm_settings_window_months_check CHECK ((window_months = ANY (ARRAY[12, 24, 36])))
);


--
-- Name: shipping_label_prints; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shipping_label_prints (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    provider text NOT NULL,
    external_id text NOT NULL,
    integration_id uuid,
    order_number text,
    first_printed_at timestamp with time zone DEFAULT now() NOT NULL,
    last_printed_at timestamp with time zone DEFAULT now() NOT NULL,
    print_count integer DEFAULT 1 NOT NULL,
    last_printed_by uuid,
    CONSTRAINT shipping_label_prints_external_id_check CHECK (((length(external_id) >= 1) AND (length(external_id) <= 64))),
    CONSTRAINT shipping_label_prints_provider_check CHECK ((provider = ANY (ARRAY['enviali'::text, 'melhor_envio'::text])))
);


--
-- Name: short_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.short_links (
    code text NOT NULL,
    tenant_id uuid NOT NULL,
    target_url text NOT NULL,
    fallback_url text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '30 days'::interval) NOT NULL,
    clicks integer DEFAULT 0 NOT NULL,
    last_click_at timestamp with time zone
);


--
-- Name: tags; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tags (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    color text DEFAULT '#6B7280'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: team_invites; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_invites (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    email text NOT NULL,
    role text DEFAULT 'member'::text NOT NULL,
    permissions jsonb DEFAULT '[]'::jsonb,
    invite_token text DEFAULT ''::text NOT NULL,
    invited_by uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '7 days'::interval) NOT NULL,
    accepted_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    invite_token_hash text,
    CONSTRAINT valid_status CHECK ((status = ANY (ARRAY['pending'::text, 'accepted'::text, 'expired'::text, 'revoked'::text])))
);


--
-- Name: team_members; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.team_members (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role public.team_role DEFAULT 'member'::public.team_role NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tenant_ai_credentials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_ai_credentials (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    provider text DEFAULT 'lovable'::text NOT NULL,
    api_key_encrypted text,
    is_active boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    is_default boolean DEFAULT false NOT NULL,
    CONSTRAINT tenant_ai_credentials_provider_check CHECK ((provider = ANY (ARRAY['lovable'::text, 'openai'::text, 'google'::text, 'groq'::text, 'mistral'::text])))
);


--
-- Name: tenant_api_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_api_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text DEFAULT 'Default'::text NOT NULL,
    key_prefix text NOT NULL,
    key_hash text NOT NULL,
    last_used_at timestamp with time zone,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tenant_business_profiles; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_business_profiles (
    tenant_id uuid NOT NULL,
    store_name text,
    segment text,
    about text,
    sells text,
    does_not_sell text,
    audience text,
    tone text,
    policies jsonb DEFAULT '{}'::jsonb NOT NULL,
    extra_rules text,
    draft_generated_at timestamp with time zone,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tenant_business_profiles_size_check CHECK (((COALESCE(length(store_name), 0) <= 200) AND (COALESCE(length(segment), 0) <= 200) AND (COALESCE(length(about), 0) <= 4000) AND (COALESCE(length(sells), 0) <= 4000) AND (COALESCE(length(does_not_sell), 0) <= 2000) AND (COALESCE(length(audience), 0) <= 2000) AND (COALESCE(length(tone), 0) <= 1000) AND (COALESCE(length(extra_rules), 0) <= 4000) AND (length((policies)::text) <= 12000)))
);


--
-- Name: tenant_knowledge_docs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_knowledge_docs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    title text NOT NULL,
    category text,
    content text NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    fts tsvector GENERATED ALWAYS AS (((setweight(to_tsvector('portuguese'::regconfig, public.immutable_unaccent(COALESCE(title, ''::text))), 'A'::"char") || setweight(to_tsvector('portuguese'::regconfig, public.immutable_unaccent(COALESCE(category, ''::text))), 'B'::"char")) || setweight(to_tsvector('portuguese'::regconfig, public.immutable_unaccent(COALESCE(content, ''::text))), 'C'::"char"))) STORED,
    CONSTRAINT tenant_knowledge_docs_size_check CHECK ((((length(btrim(title)) >= 1) AND (length(btrim(title)) <= 200)) AND ((length(btrim(content)) >= 1) AND (length(btrim(content)) <= 6000)) AND (COALESCE(length(category), 0) <= 100)))
);


--
-- Name: tenant_tokens; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    balance integer DEFAULT 0 NOT NULL,
    plan_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.tenant_tokens REPLICA IDENTITY FULL;


--
-- Name: tenant_webhooks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_webhooks (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    name text NOT NULL,
    url text NOT NULL,
    events text[] DEFAULT '{}'::text[] NOT NULL,
    secret text,
    is_active boolean DEFAULT true NOT NULL,
    last_triggered_at timestamp with time zone,
    success_count integer DEFAULT 0 NOT NULL,
    failure_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tenant_whitelabel; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenant_whitelabel (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    company_name text,
    logo_url text,
    favicon_url text,
    colors jsonb DEFAULT '{"accent": "#f59e0b", "primary": "#6d28d9", "secondary": "#a855f7", "background": "#0f0f23", "foreground": "#ffffff"}'::jsonb NOT NULL,
    custom_domain text,
    domain_verified boolean DEFAULT false NOT NULL,
    hide_branding boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: tenants; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tenants (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    owner_id uuid NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: token_plans; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.token_plans (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    tokens integer NOT NULL,
    price numeric NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: token_transactions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.token_transactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    amount integer NOT NULL,
    type text NOT NULL,
    description text,
    reference_id text,
    balance_after integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.token_transactions REPLICA IDENTITY FULL;


--
-- Name: webhook_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.webhook_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid,
    provider text NOT NULL,
    channel_id uuid,
    event_type text NOT NULL,
    provider_message_id text,
    payload_json jsonb NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    processed_at timestamp with time zone,
    processing_status text DEFAULT 'pending'::text NOT NULL,
    error_json jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT webhook_events_processing_status_check CHECK ((processing_status = ANY (ARRAY['pending'::text, 'processed'::text, 'ignored'::text, 'failed'::text])))
);


--
-- Name: whatsapp_channels; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whatsapp_channels (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    provider text NOT NULL,
    display_name text NOT NULL,
    phone_e164 text,
    provider_account_id text,
    waba_id text,
    status text DEFAULT 'disconnected'::text NOT NULL,
    webhook_secret text,
    access_token text,
    metadata_json jsonb DEFAULT '{}'::jsonb,
    integration_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT whatsapp_channels_provider_check CHECK ((provider = ANY (ARRAY['evolution'::text, 'meta'::text]))),
    CONSTRAINT whatsapp_channels_status_check CHECK ((status = ANY (ARRAY['connected'::text, 'disconnected'::text])))
);


--
-- Name: whatsapp_health_alerts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whatsapp_health_alerts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    tenant_id uuid NOT NULL,
    integration_id uuid,
    instance_name text NOT NULL,
    kind text NOT NULL,
    message text NOT NULL,
    details jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    resolved_at timestamp with time zone,
    CONSTRAINT whatsapp_health_alerts_kind_check CHECK ((kind = ANY (ARRAY['disconnected'::text, 'unstable'::text, 'session_conflict'::text, 'not_receiving'::text, 'not_reaching_system'::text])))
);


--
-- Name: whatsapp_send_pace; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whatsapp_send_pace (
    instance_name text NOT NULL,
    next_slot_at timestamp with time zone DEFAULT now() NOT NULL,
    last_sent_at timestamp with time zone,
    warm_until timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    down_since timestamp with time zone,
    recovery_until timestamp with time zone,
    day date,
    day_marketing integer DEFAULT 0 NOT NULL,
    day_promo integer DEFAULT 0 NOT NULL,
    marketing_daily_cap integer DEFAULT 25 NOT NULL,
    promo_daily_cap integer DEFAULT 8 NOT NULL,
    reminder_reserve integer DEFAULT 5 NOT NULL
);


--
-- Name: abandonment_flow_sends abandonment_flow_sends_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.abandonment_flow_sends
    ADD CONSTRAINT abandonment_flow_sends_pkey PRIMARY KEY (id);


--
-- Name: abandonment_flow_sends abandonment_flow_sends_uniq; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.abandonment_flow_sends
    ADD CONSTRAINT abandonment_flow_sends_uniq UNIQUE (abandonment_id, step_id, channel);


--
-- Name: abandonment_flows abandonment_flows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.abandonment_flows
    ADD CONSTRAINT abandonment_flows_pkey PRIMARY KEY (tenant_id, kind);


--
-- Name: ai_agent_column_assignments ai_agent_column_assignments_column_id_tenant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agent_column_assignments
    ADD CONSTRAINT ai_agent_column_assignments_column_id_tenant_id_key UNIQUE (column_id, tenant_id);


--
-- Name: ai_agent_column_assignments ai_agent_column_assignments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agent_column_assignments
    ADD CONSTRAINT ai_agent_column_assignments_pkey PRIMARY KEY (id);


--
-- Name: ai_agents ai_agents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agents
    ADD CONSTRAINT ai_agents_pkey PRIMARY KEY (id);


--
-- Name: ai_assistant_configs ai_assistant_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_assistant_configs
    ADD CONSTRAINT ai_assistant_configs_pkey PRIMARY KEY (id);


--
-- Name: ai_assistant_configs ai_assistant_configs_tenant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_assistant_configs
    ADD CONSTRAINT ai_assistant_configs_tenant_id_key UNIQUE (tenant_id);


--
-- Name: ai_provider_health ai_provider_health_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_provider_health
    ADD CONSTRAINT ai_provider_health_pkey PRIMARY KEY (id);


--
-- Name: ai_provider_health ai_provider_health_tenant_id_provider_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_provider_health
    ADD CONSTRAINT ai_provider_health_tenant_id_provider_key UNIQUE (tenant_id, provider);


--
-- Name: ai_usage_logs ai_usage_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_usage_logs
    ADD CONSTRAINT ai_usage_logs_pkey PRIMARY KEY (id);


--
-- Name: auto_messages auto_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auto_messages
    ADD CONSTRAINT auto_messages_pkey PRIMARY KEY (id);


--
-- Name: auto_messages auto_messages_tenant_id_message_type_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auto_messages
    ADD CONSTRAINT auto_messages_tenant_id_message_type_key UNIQUE (tenant_id, message_type);


--
-- Name: birthday_configs birthday_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.birthday_configs
    ADD CONSTRAINT birthday_configs_pkey PRIMARY KEY (id);


--
-- Name: birthday_executions birthday_executions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.birthday_executions
    ADD CONSTRAINT birthday_executions_pkey PRIMARY KEY (id);


--
-- Name: bling_code_mappings bling_code_mappings_integration_id_mapping_type_original_co_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_code_mappings
    ADD CONSTRAINT bling_code_mappings_integration_id_mapping_type_original_co_key UNIQUE (integration_id, mapping_type, original_code);


--
-- Name: bling_code_mappings bling_code_mappings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_code_mappings
    ADD CONSTRAINT bling_code_mappings_pkey PRIMARY KEY (id);


--
-- Name: bling_connections bling_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_connections
    ADD CONSTRAINT bling_connections_pkey PRIMARY KEY (id);


--
-- Name: bling_customers bling_customers_bling_id_integration_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_customers
    ADD CONSTRAINT bling_customers_bling_id_integration_id_key UNIQUE (bling_id, integration_id);


--
-- Name: bling_customers bling_customers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_customers
    ADD CONSTRAINT bling_customers_pkey PRIMARY KEY (id);


--
-- Name: bling_formas_pagamento bling_formas_pagamento_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_formas_pagamento
    ADD CONSTRAINT bling_formas_pagamento_pkey PRIMARY KEY (integration_id, forma_id);


--
-- Name: bling_order_items bling_order_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_order_items
    ADD CONSTRAINT bling_order_items_pkey PRIMARY KEY (id);


--
-- Name: bling_orders bling_orders_bling_id_integration_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_orders
    ADD CONSTRAINT bling_orders_bling_id_integration_id_key UNIQUE (bling_id, integration_id);


--
-- Name: bling_orders bling_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_orders
    ADD CONSTRAINT bling_orders_pkey PRIMARY KEY (id);


--
-- Name: bling_products bling_products_bling_id_integration_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_products
    ADD CONSTRAINT bling_products_bling_id_integration_id_key UNIQUE (bling_id, integration_id);


--
-- Name: bling_products bling_products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_products
    ADD CONSTRAINT bling_products_pkey PRIMARY KEY (id);


--
-- Name: bling_situacoes bling_situacoes_integration_id_situacao_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_situacoes
    ADD CONSTRAINT bling_situacoes_integration_id_situacao_id_key UNIQUE (integration_id, situacao_id);


--
-- Name: bling_situacoes bling_situacoes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_situacoes
    ADD CONSTRAINT bling_situacoes_pkey PRIMARY KEY (id);


--
-- Name: bling_sync_jobs bling_sync_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_sync_jobs
    ADD CONSTRAINT bling_sync_jobs_pkey PRIMARY KEY (id);


--
-- Name: bling_sync_logs bling_sync_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_sync_logs
    ADD CONSTRAINT bling_sync_logs_pkey PRIMARY KEY (id);


--
-- Name: bling_webhook_events bling_webhook_events_event_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_webhook_events
    ADD CONSTRAINT bling_webhook_events_event_key_key UNIQUE (event_key);


--
-- Name: bling_webhook_events bling_webhook_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_webhook_events
    ADD CONSTRAINT bling_webhook_events_pkey PRIMARY KEY (id);


--
-- Name: bulk_campaigns bulk_campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bulk_campaigns
    ADD CONSTRAINT bulk_campaigns_pkey PRIMARY KEY (id);


--
-- Name: business_hours business_hours_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.business_hours
    ADD CONSTRAINT business_hours_pkey PRIMARY KEY (id);


--
-- Name: business_hours business_hours_tenant_id_day_of_week_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.business_hours
    ADD CONSTRAINT business_hours_tenant_id_day_of_week_key UNIQUE (tenant_id, day_of_week);


--
-- Name: campaign_contacts campaign_contacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campaign_contacts
    ADD CONSTRAINT campaign_contacts_pkey PRIMARY KEY (id);


--
-- Name: cashback_balances cashback_balances_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_balances
    ADD CONSTRAINT cashback_balances_pkey PRIMARY KEY (id);


--
-- Name: cashback_configs cashback_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_configs
    ADD CONSTRAINT cashback_configs_pkey PRIMARY KEY (id);


--
-- Name: cashback_credits cashback_credits_order_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_credits
    ADD CONSTRAINT cashback_credits_order_unique UNIQUE (tenant_id, order_number);


--
-- Name: cashback_credits cashback_credits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_credits
    ADD CONSTRAINT cashback_credits_pkey PRIMARY KEY (id);


--
-- Name: cashback_exclusions cashback_exclusions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_exclusions
    ADD CONSTRAINT cashback_exclusions_pkey PRIMARY KEY (id);


--
-- Name: cashback_exclusions cashback_exclusions_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_exclusions
    ADD CONSTRAINT cashback_exclusions_unique UNIQUE (tenant_id, customer_key);


--
-- Name: cashback_executions cashback_executions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_executions
    ADD CONSTRAINT cashback_executions_pkey PRIMARY KEY (id);


--
-- Name: cashback_reminders cashback_reminders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_reminders
    ADD CONSTRAINT cashback_reminders_pkey PRIMARY KEY (id);


--
-- Name: chatbot_flow_edges chatbot_flow_edges_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flow_edges
    ADD CONSTRAINT chatbot_flow_edges_pkey PRIMARY KEY (id);


--
-- Name: chatbot_flow_nodes chatbot_flow_nodes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flow_nodes
    ADD CONSTRAINT chatbot_flow_nodes_pkey PRIMARY KEY (id);


--
-- Name: chatbot_flow_sessions chatbot_flow_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flow_sessions
    ADD CONSTRAINT chatbot_flow_sessions_pkey PRIMARY KEY (id);


--
-- Name: chatbot_flows chatbot_flows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flows
    ADD CONSTRAINT chatbot_flows_pkey PRIMARY KEY (id);


--
-- Name: churn_campaign_configs churn_campaign_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.churn_campaign_configs
    ADD CONSTRAINT churn_campaign_configs_pkey PRIMARY KEY (id);


--
-- Name: churn_campaign_triggers churn_campaign_triggers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.churn_campaign_triggers
    ADD CONSTRAINT churn_campaign_triggers_pkey PRIMARY KEY (id);


--
-- Name: circuit_breaker_state circuit_breaker_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.circuit_breaker_state
    ADD CONSTRAINT circuit_breaker_state_pkey PRIMARY KEY (id);


--
-- Name: circuit_breaker_state circuit_breaker_state_provider_tenant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.circuit_breaker_state
    ADD CONSTRAINT circuit_breaker_state_provider_tenant_id_key UNIQUE (provider, tenant_id);


--
-- Name: contact_blocks contact_blocks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_blocks
    ADD CONSTRAINT contact_blocks_pkey PRIMARY KEY (id);


--
-- Name: contact_blocks contact_blocks_tenant_id_phone_e164_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_blocks
    ADD CONSTRAINT contact_blocks_tenant_id_phone_e164_key UNIQUE (tenant_id, phone_e164);


--
-- Name: contact_custom_field_values contact_custom_field_values_contact_id_field_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_custom_field_values
    ADD CONSTRAINT contact_custom_field_values_contact_id_field_id_key UNIQUE (contact_id, field_id);


--
-- Name: contact_custom_field_values contact_custom_field_values_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_custom_field_values
    ADD CONSTRAINT contact_custom_field_values_pkey PRIMARY KEY (id);


--
-- Name: contact_custom_fields contact_custom_fields_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_custom_fields
    ADD CONSTRAINT contact_custom_fields_pkey PRIMARY KEY (id);


--
-- Name: contact_custom_fields contact_custom_fields_tenant_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_custom_fields
    ADD CONSTRAINT contact_custom_fields_tenant_id_name_key UNIQUE (tenant_id, name);


--
-- Name: contact_merges contact_merges_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_merges
    ADD CONSTRAINT contact_merges_pkey PRIMARY KEY (id);


--
-- Name: contact_policies contact_policies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_policies
    ADD CONSTRAINT contact_policies_pkey PRIMARY KEY (tenant_id);


--
-- Name: contacts contacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_pkey PRIMARY KEY (id);


--
-- Name: contacts contacts_tenant_id_phone_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_tenant_id_phone_key UNIQUE (tenant_id, phone);


--
-- Name: conversation_events conversation_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversation_events
    ADD CONSTRAINT conversation_events_pkey PRIMARY KEY (id);


--
-- Name: conversation_tags conversation_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversation_tags
    ADD CONSTRAINT conversation_tags_pkey PRIMARY KEY (conversation_id, tag_id);


--
-- Name: conversations conversations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_pkey PRIMARY KEY (id);


--
-- Name: crm_segments crm_segments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.crm_segments
    ADD CONSTRAINT crm_segments_pkey PRIMARY KEY (id);


--
-- Name: customer_rfm_category_snapshots customer_rfm_category_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_rfm_category_snapshots
    ADD CONSTRAINT customer_rfm_category_snapshots_pkey PRIMARY KEY (id);


--
-- Name: customer_rfm_profit customer_rfm_profit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_rfm_profit
    ADD CONSTRAINT customer_rfm_profit_pkey PRIMARY KEY (integration_id, customer_id);


--
-- Name: customer_rfm_snapshots customer_rfm_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_rfm_snapshots
    ADD CONSTRAINT customer_rfm_snapshots_pkey PRIMARY KEY (id);


--
-- Name: customer_tags customer_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_tags
    ADD CONSTRAINT customer_tags_pkey PRIMARY KEY (customer_id, tag_id);


--
-- Name: customer_touches customer_touches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_touches
    ADD CONSTRAINT customer_touches_pkey PRIMARY KEY (id);


--
-- Name: dead_letter_queue dead_letter_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dead_letter_queue
    ADD CONSTRAINT dead_letter_queue_pkey PRIMARY KEY (id);


--
-- Name: domain_event_deliveries domain_event_deliveries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.domain_event_deliveries
    ADD CONSTRAINT domain_event_deliveries_pkey PRIMARY KEY (event_id, consumer);


--
-- Name: domain_events domain_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.domain_events
    ADD CONSTRAINT domain_events_pkey PRIMARY KEY (id);


--
-- Name: email_campaign_conversions email_campaign_conversions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_conversions
    ADD CONSTRAINT email_campaign_conversions_pkey PRIMARY KEY (id);


--
-- Name: email_campaign_conversions email_campaign_conversions_tenant_id_platform_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_conversions
    ADD CONSTRAINT email_campaign_conversions_tenant_id_platform_order_id_key UNIQUE (tenant_id, platform, order_id);


--
-- Name: email_campaign_coupons email_campaign_coupons_campaign_id_code_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_coupons
    ADD CONSTRAINT email_campaign_coupons_campaign_id_code_key UNIQUE (campaign_id, code);


--
-- Name: email_campaign_coupons email_campaign_coupons_campaign_id_recipient_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_coupons
    ADD CONSTRAINT email_campaign_coupons_campaign_id_recipient_email_key UNIQUE (campaign_id, recipient_email);


--
-- Name: email_campaign_coupons email_campaign_coupons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_coupons
    ADD CONSTRAINT email_campaign_coupons_pkey PRIMARY KEY (id);


--
-- Name: email_campaign_logs email_campaign_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_logs
    ADD CONSTRAINT email_campaign_logs_pkey PRIMARY KEY (id);


--
-- Name: email_campaigns email_campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaigns
    ADD CONSTRAINT email_campaigns_pkey PRIMARY KEY (id);


--
-- Name: email_events email_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_events
    ADD CONSTRAINT email_events_pkey PRIMARY KEY (id);


--
-- Name: email_integration_senders email_integration_senders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_integration_senders
    ADD CONSTRAINT email_integration_senders_pkey PRIMARY KEY (id);


--
-- Name: email_integrations email_integrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_integrations
    ADD CONSTRAINT email_integrations_pkey PRIMARY KEY (id);


--
-- Name: email_send_queue email_send_queue_campaign_id_recipient_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_send_queue
    ADD CONSTRAINT email_send_queue_campaign_id_recipient_email_key UNIQUE (campaign_id, recipient_email);


--
-- Name: email_send_queue email_send_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_send_queue
    ADD CONSTRAINT email_send_queue_pkey PRIMARY KEY (id);


--
-- Name: email_suppression_list email_suppression_list_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_suppression_list
    ADD CONSTRAINT email_suppression_list_pkey PRIMARY KEY (id);


--
-- Name: email_suppression_list email_suppression_list_tenant_id_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_suppression_list
    ADD CONSTRAINT email_suppression_list_tenant_id_email_key UNIQUE (tenant_id, email);


--
-- Name: email_templates email_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_templates
    ADD CONSTRAINT email_templates_pkey PRIMARY KEY (id);


--
-- Name: email_unsubscribe_tokens email_unsubscribe_tokens_campaign_id_recipient_email_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_unsubscribe_tokens
    ADD CONSTRAINT email_unsubscribe_tokens_campaign_id_recipient_email_key UNIQUE (campaign_id, recipient_email);


--
-- Name: email_unsubscribe_tokens email_unsubscribe_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_unsubscribe_tokens
    ADD CONSTRAINT email_unsubscribe_tokens_pkey PRIMARY KEY (id);


--
-- Name: function_metrics function_metrics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.function_metrics
    ADD CONSTRAINT function_metrics_pkey PRIMARY KEY (id);


--
-- Name: ga4_order_sources ga4_order_sources_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ga4_order_sources
    ADD CONSTRAINT ga4_order_sources_pkey PRIMARY KEY (tenant_id, transaction_id);


--
-- Name: generated_coupons generated_coupons_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generated_coupons
    ADD CONSTRAINT generated_coupons_pkey PRIMARY KEY (id);


--
-- Name: google_ads_account_budget google_ads_account_budget_account_id_account_budget_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_account_budget
    ADD CONSTRAINT google_ads_account_budget_account_id_account_budget_id_key UNIQUE (account_id, account_budget_id);


--
-- Name: google_ads_account_budget google_ads_account_budget_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_account_budget
    ADD CONSTRAINT google_ads_account_budget_pkey PRIMARY KEY (id);


--
-- Name: google_ads_accounts google_ads_accounts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_accounts
    ADD CONSTRAINT google_ads_accounts_pkey PRIMARY KEY (id);


--
-- Name: google_ads_accounts google_ads_accounts_tenant_id_customer_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_accounts
    ADD CONSTRAINT google_ads_accounts_tenant_id_customer_id_key UNIQUE (tenant_id, customer_id);


--
-- Name: google_ads_action_outcomes google_ads_action_outcomes_audit_id_horizon_days_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_action_outcomes
    ADD CONSTRAINT google_ads_action_outcomes_audit_id_horizon_days_key UNIQUE (audit_id, horizon_days);


--
-- Name: google_ads_action_outcomes google_ads_action_outcomes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_action_outcomes
    ADD CONSTRAINT google_ads_action_outcomes_pkey PRIMARY KEY (id);


--
-- Name: google_ads_ad_groups google_ads_ad_groups_account_id_ad_group_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_ad_groups
    ADD CONSTRAINT google_ads_ad_groups_account_id_ad_group_id_key UNIQUE (account_id, ad_group_id);


--
-- Name: google_ads_ad_groups google_ads_ad_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_ad_groups
    ADD CONSTRAINT google_ads_ad_groups_pkey PRIMARY KEY (id);


--
-- Name: google_ads_ads google_ads_ads_account_id_ad_group_id_ad_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_ads
    ADD CONSTRAINT google_ads_ads_account_id_ad_group_id_ad_id_key UNIQUE (account_id, ad_group_id, ad_id);


--
-- Name: google_ads_ads google_ads_ads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_ads
    ADD CONSTRAINT google_ads_ads_pkey PRIMARY KEY (id);


--
-- Name: google_ads_asset_group_assets google_ads_asset_group_assets_account_id_asset_group_id_ass_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_asset_group_assets
    ADD CONSTRAINT google_ads_asset_group_assets_account_id_asset_group_id_ass_key UNIQUE (account_id, asset_group_id, asset_id, field_type);


--
-- Name: google_ads_asset_group_assets google_ads_asset_group_assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_asset_group_assets
    ADD CONSTRAINT google_ads_asset_group_assets_pkey PRIMARY KEY (id);


--
-- Name: google_ads_asset_groups google_ads_asset_groups_account_id_asset_group_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_asset_groups
    ADD CONSTRAINT google_ads_asset_groups_account_id_asset_group_id_key UNIQUE (account_id, asset_group_id);


--
-- Name: google_ads_asset_groups google_ads_asset_groups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_asset_groups
    ADD CONSTRAINT google_ads_asset_groups_pkey PRIMARY KEY (id);


--
-- Name: google_ads_audit_log google_ads_audit_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_audit_log
    ADD CONSTRAINT google_ads_audit_log_pkey PRIMARY KEY (id);


--
-- Name: google_ads_bidding_strategies google_ads_bidding_strategies_account_id_strategy_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_bidding_strategies
    ADD CONSTRAINT google_ads_bidding_strategies_account_id_strategy_id_key UNIQUE (account_id, strategy_id);


--
-- Name: google_ads_bidding_strategies google_ads_bidding_strategies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_bidding_strategies
    ADD CONSTRAINT google_ads_bidding_strategies_pkey PRIMARY KEY (id);


--
-- Name: google_ads_campaign_conversions google_ads_campaign_conversio_account_id_campaign_id_month__key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaign_conversions
    ADD CONSTRAINT google_ads_campaign_conversio_account_id_campaign_id_month__key UNIQUE (account_id, campaign_id, month, conversion_action_name);


--
-- Name: google_ads_campaign_conversions google_ads_campaign_conversions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaign_conversions
    ADD CONSTRAINT google_ads_campaign_conversions_pkey PRIMARY KEY (id);


--
-- Name: google_ads_campaign_daily google_ads_campaign_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaign_daily
    ADD CONSTRAINT google_ads_campaign_daily_pkey PRIMARY KEY (account_id, campaign_id, date);


--
-- Name: google_ads_campaign_targets google_ads_campaign_targets_account_id_campaign_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaign_targets
    ADD CONSTRAINT google_ads_campaign_targets_account_id_campaign_id_key UNIQUE (account_id, campaign_id);


--
-- Name: google_ads_campaign_targets google_ads_campaign_targets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaign_targets
    ADD CONSTRAINT google_ads_campaign_targets_pkey PRIMARY KEY (id);


--
-- Name: google_ads_campaigns google_ads_campaigns_account_id_campaign_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaigns
    ADD CONSTRAINT google_ads_campaigns_account_id_campaign_id_key UNIQUE (account_id, campaign_id);


--
-- Name: google_ads_campaigns google_ads_campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaigns
    ADD CONSTRAINT google_ads_campaigns_pkey PRIMARY KEY (id);


--
-- Name: google_ads_changes google_ads_changes_account_id_event_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_changes
    ADD CONSTRAINT google_ads_changes_account_id_event_key_key UNIQUE (account_id, event_key);


--
-- Name: google_ads_changes google_ads_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_changes
    ADD CONSTRAINT google_ads_changes_pkey PRIMARY KEY (id);


--
-- Name: google_ads_conversion_actions google_ads_conversion_actions_account_id_conversion_action__key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_conversion_actions
    ADD CONSTRAINT google_ads_conversion_actions_account_id_conversion_action__key UNIQUE (account_id, conversion_action_id);


--
-- Name: google_ads_conversion_actions google_ads_conversion_actions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_conversion_actions
    ADD CONSTRAINT google_ads_conversion_actions_pkey PRIMARY KEY (id);


--
-- Name: google_ads_conversion_goals google_ads_conversion_goals_account_id_category_origin_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_conversion_goals
    ADD CONSTRAINT google_ads_conversion_goals_account_id_category_origin_key UNIQUE (account_id, category, origin);


--
-- Name: google_ads_conversion_goals google_ads_conversion_goals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_conversion_goals
    ADD CONSTRAINT google_ads_conversion_goals_pkey PRIMARY KEY (id);


--
-- Name: google_ads_conversion_monthly google_ads_conversion_monthly_account_id_month_conversion_a_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_conversion_monthly
    ADD CONSTRAINT google_ads_conversion_monthly_account_id_month_conversion_a_key UNIQUE (account_id, month, conversion_action_name);


--
-- Name: google_ads_conversion_monthly google_ads_conversion_monthly_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_conversion_monthly
    ADD CONSTRAINT google_ads_conversion_monthly_pkey PRIMARY KEY (id);


--
-- Name: google_ads_demographics google_ads_demographics_account_id_campaign_id_dimension_va_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_demographics
    ADD CONSTRAINT google_ads_demographics_account_id_campaign_id_dimension_va_key UNIQUE (account_id, campaign_id, dimension, value);


--
-- Name: google_ads_demographics google_ads_demographics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_demographics
    ADD CONSTRAINT google_ads_demographics_pkey PRIMARY KEY (id);


--
-- Name: google_ads_device_monthly google_ads_device_monthly_account_id_campaign_id_device_mon_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_device_monthly
    ADD CONSTRAINT google_ads_device_monthly_account_id_campaign_id_device_mon_key UNIQUE (account_id, campaign_id, device, month);


--
-- Name: google_ads_device_monthly google_ads_device_monthly_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_device_monthly
    ADD CONSTRAINT google_ads_device_monthly_pkey PRIMARY KEY (id);


--
-- Name: google_ads_geo_stats google_ads_geo_stats_account_id_campaign_id_region_key_loca_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_geo_stats
    ADD CONSTRAINT google_ads_geo_stats_account_id_campaign_id_region_key_loca_key UNIQUE (account_id, campaign_id, region_key, location_type);


--
-- Name: google_ads_geo_stats google_ads_geo_stats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_geo_stats
    ADD CONSTRAINT google_ads_geo_stats_pkey PRIMARY KEY (id);


--
-- Name: google_ads_google_recommendations google_ads_google_recommendations_account_id_rec_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_google_recommendations
    ADD CONSTRAINT google_ads_google_recommendations_account_id_rec_key_key UNIQUE (account_id, rec_key);


--
-- Name: google_ads_google_recommendations google_ads_google_recommendations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_google_recommendations
    ADD CONSTRAINT google_ads_google_recommendations_pkey PRIMARY KEY (id);


--
-- Name: google_ads_hour_stats google_ads_hour_stats_account_id_year_day_of_week_hour_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_hour_stats
    ADD CONSTRAINT google_ads_hour_stats_account_id_year_day_of_week_hour_key UNIQUE (account_id, year, day_of_week, hour);


--
-- Name: google_ads_hour_stats google_ads_hour_stats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_hour_stats
    ADD CONSTRAINT google_ads_hour_stats_pkey PRIMARY KEY (id);


--
-- Name: google_ads_impression_share google_ads_impression_share_account_id_campaign_id_month_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_impression_share
    ADD CONSTRAINT google_ads_impression_share_account_id_campaign_id_month_key UNIQUE (account_id, campaign_id, month);


--
-- Name: google_ads_impression_share google_ads_impression_share_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_impression_share
    ADD CONSTRAINT google_ads_impression_share_pkey PRIMARY KEY (id);


--
-- Name: google_ads_keywords google_ads_keywords_account_id_ad_group_id_criterion_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_keywords
    ADD CONSTRAINT google_ads_keywords_account_id_ad_group_id_criterion_id_key UNIQUE (account_id, ad_group_id, criterion_id);


--
-- Name: google_ads_keywords google_ads_keywords_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_keywords
    ADD CONSTRAINT google_ads_keywords_pkey PRIMARY KEY (id);


--
-- Name: google_ads_landing_pages google_ads_landing_pages_account_id_url_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_landing_pages
    ADD CONSTRAINT google_ads_landing_pages_account_id_url_key UNIQUE (account_id, url);


--
-- Name: google_ads_landing_pages google_ads_landing_pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_landing_pages
    ADD CONSTRAINT google_ads_landing_pages_pkey PRIMARY KEY (id);


--
-- Name: google_ads_negatives google_ads_negatives_account_id_source_ref_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_negatives
    ADD CONSTRAINT google_ads_negatives_account_id_source_ref_id_key UNIQUE (account_id, source, ref_id);


--
-- Name: google_ads_negatives google_ads_negatives_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_negatives
    ADD CONSTRAINT google_ads_negatives_pkey PRIMARY KEY (id);


--
-- Name: google_ads_offline_conversions google_ads_offline_conversions_account_id_order_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_offline_conversions
    ADD CONSTRAINT google_ads_offline_conversions_account_id_order_number_key UNIQUE (account_id, order_number);


--
-- Name: google_ads_offline_conversions google_ads_offline_conversions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_offline_conversions
    ADD CONSTRAINT google_ads_offline_conversions_pkey PRIMARY KEY (id);


--
-- Name: google_ads_products google_ads_products_account_id_item_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_products
    ADD CONSTRAINT google_ads_products_account_id_item_id_key UNIQUE (account_id, item_id);


--
-- Name: google_ads_products google_ads_products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_products
    ADD CONSTRAINT google_ads_products_pkey PRIMARY KEY (id);


--
-- Name: google_ads_recommendations google_ads_recommendations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_recommendations
    ADD CONSTRAINT google_ads_recommendations_pkey PRIMARY KEY (id);


--
-- Name: google_ads_search_terms google_ads_search_terms_account_id_campaign_id_ad_group_id__key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_search_terms
    ADD CONSTRAINT google_ads_search_terms_account_id_campaign_id_ad_group_id__key UNIQUE (account_id, campaign_id, ad_group_id, search_term, year);


--
-- Name: google_ads_search_terms google_ads_search_terms_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_search_terms
    ADD CONSTRAINT google_ads_search_terms_pkey PRIMARY KEY (id);


--
-- Name: google_ads_unit_economics google_ads_unit_economics_account_id_window_months_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_unit_economics
    ADD CONSTRAINT google_ads_unit_economics_account_id_window_months_key UNIQUE (account_id, window_months);


--
-- Name: google_ads_unit_economics google_ads_unit_economics_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_unit_economics
    ADD CONSTRAINT google_ads_unit_economics_pkey PRIMARY KEY (id);


--
-- Name: google_ads_user_lists google_ads_user_lists_account_id_user_list_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_user_lists
    ADD CONSTRAINT google_ads_user_lists_account_id_user_list_id_key UNIQUE (account_id, user_list_id);


--
-- Name: google_ads_user_lists google_ads_user_lists_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_user_lists
    ADD CONSTRAINT google_ads_user_lists_pkey PRIMARY KEY (id);


--
-- Name: inbox_routing_rules inbox_routing_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbox_routing_rules
    ADD CONSTRAINT inbox_routing_rules_pkey PRIMARY KEY (id);


--
-- Name: inboxes inboxes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inboxes
    ADD CONSTRAINT inboxes_pkey PRIMARY KEY (id);


--
-- Name: instagram_ad_welcome_flows instagram_ad_welcome_flows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_ad_welcome_flows
    ADD CONSTRAINT instagram_ad_welcome_flows_pkey PRIMARY KEY (id);


--
-- Name: instagram_ai_flow_drafts instagram_ai_flow_drafts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_ai_flow_drafts
    ADD CONSTRAINT instagram_ai_flow_drafts_pkey PRIMARY KEY (id);


--
-- Name: instagram_blocked_users instagram_blocked_users_channel_id_contact_id_is_active_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_blocked_users
    ADD CONSTRAINT instagram_blocked_users_channel_id_contact_id_is_active_key UNIQUE (channel_id, contact_id, is_active);


--
-- Name: instagram_blocked_users instagram_blocked_users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_blocked_users
    ADD CONSTRAINT instagram_blocked_users_pkey PRIMARY KEY (id);


--
-- Name: instagram_channel_capabilities instagram_channel_capabilities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_channel_capabilities
    ADD CONSTRAINT instagram_channel_capabilities_pkey PRIMARY KEY (id);


--
-- Name: instagram_channel_insights instagram_channel_insights_channel_id_insight_date_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_channel_insights
    ADD CONSTRAINT instagram_channel_insights_channel_id_insight_date_key UNIQUE (channel_id, insight_date);


--
-- Name: instagram_channel_insights instagram_channel_insights_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_channel_insights
    ADD CONSTRAINT instagram_channel_insights_pkey PRIMARY KEY (id);


--
-- Name: instagram_channels instagram_channels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_channels
    ADD CONSTRAINT instagram_channels_pkey PRIMARY KEY (id);


--
-- Name: instagram_comment_queue instagram_comment_queue_ig_comment_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_comment_queue
    ADD CONSTRAINT instagram_comment_queue_ig_comment_id_key UNIQUE (ig_comment_id);


--
-- Name: instagram_comment_queue instagram_comment_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_comment_queue
    ADD CONSTRAINT instagram_comment_queue_pkey PRIMARY KEY (id);


--
-- Name: instagram_comment_replies_log instagram_comment_replies_log_comment_id_reply_type_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_comment_replies_log
    ADD CONSTRAINT instagram_comment_replies_log_comment_id_reply_type_key UNIQUE (comment_id, reply_type);


--
-- Name: instagram_comment_replies_log instagram_comment_replies_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_comment_replies_log
    ADD CONSTRAINT instagram_comment_replies_log_pkey PRIMARY KEY (id);


--
-- Name: instagram_contact_pauses instagram_contact_pauses_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_contact_pauses
    ADD CONSTRAINT instagram_contact_pauses_pkey PRIMARY KEY (id);


--
-- Name: instagram_contact_tags instagram_contact_tags_contact_id_tag_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_contact_tags
    ADD CONSTRAINT instagram_contact_tags_contact_id_tag_id_key UNIQUE (contact_id, tag_id);


--
-- Name: instagram_contact_tags instagram_contact_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_contact_tags
    ADD CONSTRAINT instagram_contact_tags_pkey PRIMARY KEY (id);


--
-- Name: instagram_contacts instagram_contacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_contacts
    ADD CONSTRAINT instagram_contacts_pkey PRIMARY KEY (id);


--
-- Name: instagram_content instagram_content_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_content
    ADD CONSTRAINT instagram_content_pkey PRIMARY KEY (id);


--
-- Name: instagram_cta_link_clicks instagram_cta_link_clicks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_cta_link_clicks
    ADD CONSTRAINT instagram_cta_link_clicks_pkey PRIMARY KEY (id);


--
-- Name: instagram_cta_links instagram_cta_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_cta_links
    ADD CONSTRAINT instagram_cta_links_pkey PRIMARY KEY (id);


--
-- Name: instagram_data_collection_events instagram_data_collection_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_data_collection_events
    ADD CONSTRAINT instagram_data_collection_events_pkey PRIMARY KEY (id);


--
-- Name: instagram_deep_links instagram_deep_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_deep_links
    ADD CONSTRAINT instagram_deep_links_pkey PRIMARY KEY (id);


--
-- Name: instagram_deep_links instagram_deep_links_tenant_id_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_deep_links
    ADD CONSTRAINT instagram_deep_links_tenant_id_slug_key UNIQUE (tenant_id, slug);


--
-- Name: instagram_event_log instagram_event_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_event_log
    ADD CONSTRAINT instagram_event_log_pkey PRIMARY KEY (id);


--
-- Name: instagram_experimental_executions instagram_experimental_executions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_experimental_executions
    ADD CONSTRAINT instagram_experimental_executions_pkey PRIMARY KEY (id);


--
-- Name: instagram_feature_flags instagram_feature_flags_channel_id_feature_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_feature_flags
    ADD CONSTRAINT instagram_feature_flags_channel_id_feature_key_key UNIQUE (channel_id, feature_key);


--
-- Name: instagram_feature_flags instagram_feature_flags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_feature_flags
    ADD CONSTRAINT instagram_feature_flags_pkey PRIMARY KEY (id);


--
-- Name: instagram_flow_edges instagram_flow_edges_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_edges
    ADD CONSTRAINT instagram_flow_edges_pkey PRIMARY KEY (id);


--
-- Name: instagram_flow_nodes instagram_flow_nodes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_nodes
    ADD CONSTRAINT instagram_flow_nodes_pkey PRIMARY KEY (id);


--
-- Name: instagram_flow_run_steps instagram_flow_run_steps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_run_steps
    ADD CONSTRAINT instagram_flow_run_steps_pkey PRIMARY KEY (id);


--
-- Name: instagram_flow_runs instagram_flow_runs_idempotency_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_runs
    ADD CONSTRAINT instagram_flow_runs_idempotency_key_key UNIQUE (idempotency_key);


--
-- Name: instagram_flow_runs instagram_flow_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_runs
    ADD CONSTRAINT instagram_flow_runs_pkey PRIMARY KEY (id);


--
-- Name: instagram_flow_versions instagram_flow_versions_flow_id_version_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_versions
    ADD CONSTRAINT instagram_flow_versions_flow_id_version_number_key UNIQUE (flow_id, version_number);


--
-- Name: instagram_flow_versions instagram_flow_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_versions
    ADD CONSTRAINT instagram_flow_versions_pkey PRIMARY KEY (id);


--
-- Name: instagram_flows instagram_flows_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flows
    ADD CONSTRAINT instagram_flows_pkey PRIMARY KEY (id);


--
-- Name: instagram_follow_dm_configs instagram_follow_dm_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_follow_dm_configs
    ADD CONSTRAINT instagram_follow_dm_configs_pkey PRIMARY KEY (id);


--
-- Name: instagram_ice_breakers instagram_ice_breakers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_ice_breakers
    ADD CONSTRAINT instagram_ice_breakers_pkey PRIMARY KEY (id);


--
-- Name: instagram_media_insights instagram_media_insights_channel_id_ig_media_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_media_insights
    ADD CONSTRAINT instagram_media_insights_channel_id_ig_media_id_key UNIQUE (channel_id, ig_media_id);


--
-- Name: instagram_media_insights instagram_media_insights_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_media_insights
    ADD CONSTRAINT instagram_media_insights_pkey PRIMARY KEY (id);


--
-- Name: instagram_media_watchlist instagram_media_watchlist_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_media_watchlist
    ADD CONSTRAINT instagram_media_watchlist_pkey PRIMARY KEY (id);


--
-- Name: instagram_messages instagram_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_messages
    ADD CONSTRAINT instagram_messages_pkey PRIMARY KEY (id);


--
-- Name: instagram_metrics_daily instagram_metrics_daily_channel_id_metric_date_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_metrics_daily
    ADD CONSTRAINT instagram_metrics_daily_channel_id_metric_date_key UNIQUE (channel_id, metric_date);


--
-- Name: instagram_metrics_daily instagram_metrics_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_metrics_daily
    ADD CONSTRAINT instagram_metrics_daily_pkey PRIMARY KEY (id);


--
-- Name: instagram_outbox instagram_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_outbox
    ADD CONSTRAINT instagram_outbox_pkey PRIMARY KEY (id);


--
-- Name: instagram_persistent_menu_items instagram_persistent_menu_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_persistent_menu_items
    ADD CONSTRAINT instagram_persistent_menu_items_pkey PRIMARY KEY (id);


--
-- Name: instagram_quick_automation_installs instagram_quick_automation_installs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_quick_automation_installs
    ADD CONSTRAINT instagram_quick_automation_installs_pkey PRIMARY KEY (id);


--
-- Name: instagram_quick_automation_templates instagram_quick_automation_templates_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_quick_automation_templates
    ADD CONSTRAINT instagram_quick_automation_templates_pkey PRIMARY KEY (id);


--
-- Name: instagram_quick_automation_templates instagram_quick_automation_templates_slug_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_quick_automation_templates
    ADD CONSTRAINT instagram_quick_automation_templates_slug_key UNIQUE (slug);


--
-- Name: instagram_share_dm_configs instagram_share_dm_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_share_dm_configs
    ADD CONSTRAINT instagram_share_dm_configs_pkey PRIMARY KEY (id);


--
-- Name: instagram_tags instagram_tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_tags
    ADD CONSTRAINT instagram_tags_pkey PRIMARY KEY (id);


--
-- Name: instagram_tags instagram_tags_tenant_id_channel_id_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_tags
    ADD CONSTRAINT instagram_tags_tenant_id_channel_id_name_key UNIQUE (tenant_id, channel_id, name);


--
-- Name: instagram_term_blacklist instagram_term_blacklist_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_term_blacklist
    ADD CONSTRAINT instagram_term_blacklist_pkey PRIMARY KEY (id);


--
-- Name: instagram_threads instagram_threads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_threads
    ADD CONSTRAINT instagram_threads_pkey PRIMARY KEY (id);


--
-- Name: instagram_trigger_rules instagram_trigger_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_trigger_rules
    ADD CONSTRAINT instagram_trigger_rules_pkey PRIMARY KEY (id);


--
-- Name: instagram_webhook_deliveries instagram_webhook_deliveries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_webhook_deliveries
    ADD CONSTRAINT instagram_webhook_deliveries_pkey PRIMARY KEY (id);


--
-- Name: integrations integrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integrations
    ADD CONSTRAINT integrations_pkey PRIMARY KEY (id);


--
-- Name: kanban_columns kanban_columns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.kanban_columns
    ADD CONSTRAINT kanban_columns_pkey PRIMARY KEY (id);


--
-- Name: leads leads_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_pkey PRIMARY KEY (id);


--
-- Name: li_abandonment_campaigns li_abandonment_campaigns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_abandonment_campaigns
    ADD CONSTRAINT li_abandonment_campaigns_pkey PRIMARY KEY (id);


--
-- Name: li_abandonment_campaigns li_abandonment_campaigns_uniq; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_abandonment_campaigns
    ADD CONSTRAINT li_abandonment_campaigns_uniq UNIQUE (integration_id, li_campaign_id);


--
-- Name: li_customers li_customers_integration_id_loja_integrada_customer_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_customers
    ADD CONSTRAINT li_customers_integration_id_loja_integrada_customer_id_key UNIQUE (integration_id, loja_integrada_customer_id);


--
-- Name: li_customers li_customers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_customers
    ADD CONSTRAINT li_customers_pkey PRIMARY KEY (id);


--
-- Name: li_grade_variations li_grade_variations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_grade_variations
    ADD CONSTRAINT li_grade_variations_pkey PRIMARY KEY (integration_id, variation_id);


--
-- Name: li_group_job_items li_group_job_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_group_job_items
    ADD CONSTRAINT li_group_job_items_pkey PRIMARY KEY (job_id, li_customer_id);


--
-- Name: li_group_jobs li_group_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_group_jobs
    ADD CONSTRAINT li_group_jobs_pkey PRIMARY KEY (id);


--
-- Name: li_marketing_outbox li_marketing_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_marketing_outbox
    ADD CONSTRAINT li_marketing_outbox_pkey PRIMARY KEY (id);


--
-- Name: li_marketing_settings li_marketing_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_marketing_settings
    ADD CONSTRAINT li_marketing_settings_pkey PRIMARY KEY (tenant_id);


--
-- Name: li_native_toggle_log li_native_toggle_log_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_native_toggle_log
    ADD CONSTRAINT li_native_toggle_log_pkey PRIMARY KEY (id);


--
-- Name: li_newsletter_scan_state li_newsletter_scan_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_newsletter_scan_state
    ADD CONSTRAINT li_newsletter_scan_state_pkey PRIMARY KEY (integration_id);


--
-- Name: li_newsletter_subscribers li_newsletter_subscribers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_newsletter_subscribers
    ADD CONSTRAINT li_newsletter_subscribers_pkey PRIMARY KEY (integration_id, li_id);


--
-- Name: li_order_items li_order_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_order_items
    ADD CONSTRAINT li_order_items_pkey PRIMARY KEY (id);


--
-- Name: li_orders li_orders_integration_id_loja_integrada_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_orders
    ADD CONSTRAINT li_orders_integration_id_loja_integrada_order_id_key UNIQUE (integration_id, loja_integrada_order_id);


--
-- Name: li_orders li_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_orders
    ADD CONSTRAINT li_orders_pkey PRIMARY KEY (id);


--
-- Name: li_products li_products_integration_id_loja_integrada_product_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_products
    ADD CONSTRAINT li_products_integration_id_loja_integrada_product_id_key UNIQUE (integration_id, loja_integrada_product_id);


--
-- Name: li_products li_products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_products
    ADD CONSTRAINT li_products_pkey PRIMARY KEY (id);


--
-- Name: li_sync_state li_sync_state_integration_id_entity_type_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_sync_state
    ADD CONSTRAINT li_sync_state_integration_id_entity_type_key UNIQUE (integration_id, entity_type);


--
-- Name: li_sync_state li_sync_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_sync_state
    ADD CONSTRAINT li_sync_state_pkey PRIMARY KEY (id);


--
-- Name: li_waitlist_snapshots li_waitlist_snapshots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_waitlist_snapshots
    ADD CONSTRAINT li_waitlist_snapshots_pkey PRIMARY KEY (integration_id, snapshot_date, product_id);


--
-- Name: li_webhook_events li_webhook_events_dedupe_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_webhook_events
    ADD CONSTRAINT li_webhook_events_dedupe_key_key UNIQUE (dedupe_key);


--
-- Name: li_webhook_events li_webhook_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_webhook_events
    ADD CONSTRAINT li_webhook_events_pkey PRIMARY KEY (id);


--
-- Name: loyalty_points loyalty_points_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_points
    ADD CONSTRAINT loyalty_points_pkey PRIMARY KEY (id);


--
-- Name: loyalty_programs loyalty_programs_integration_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_programs
    ADD CONSTRAINT loyalty_programs_integration_id_key UNIQUE (integration_id);


--
-- Name: loyalty_programs loyalty_programs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_programs
    ADD CONSTRAINT loyalty_programs_pkey PRIMARY KEY (id);


--
-- Name: me_auto_sync_configs me_auto_sync_configs_integration_id_sync_type_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.me_auto_sync_configs
    ADD CONSTRAINT me_auto_sync_configs_integration_id_sync_type_key UNIQUE (integration_id, sync_type);


--
-- Name: me_auto_sync_configs me_auto_sync_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.me_auto_sync_configs
    ADD CONSTRAINT me_auto_sync_configs_pkey PRIMARY KEY (id);


--
-- Name: me_shipments me_shipments_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.me_shipments
    ADD CONSTRAINT me_shipments_pkey PRIMARY KEY (id);


--
-- Name: me_shipments me_shipments_tenant_id_me_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.me_shipments
    ADD CONSTRAINT me_shipments_tenant_id_me_id_key UNIQUE (tenant_id, me_id);


--
-- Name: me_sync_jobs me_sync_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.me_sync_jobs
    ADD CONSTRAINT me_sync_jobs_pkey PRIMARY KEY (id);


--
-- Name: melhor_envio_tokens melhor_envio_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.melhor_envio_tokens
    ADD CONSTRAINT melhor_envio_tokens_pkey PRIMARY KEY (id);


--
-- Name: melhor_envio_tokens melhor_envio_tokens_tenant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.melhor_envio_tokens
    ADD CONSTRAINT melhor_envio_tokens_tenant_id_key UNIQUE (tenant_id);


--
-- Name: member_permissions member_permissions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_permissions
    ADD CONSTRAINT member_permissions_pkey PRIMARY KEY (id);


--
-- Name: member_permissions member_permissions_team_member_id_permission_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_permissions
    ADD CONSTRAINT member_permissions_team_member_id_permission_key UNIQUE (team_member_id, permission);


--
-- Name: message_queue message_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.message_queue
    ADD CONSTRAINT message_queue_pkey PRIMARY KEY (id);


--
-- Name: messages messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_pkey PRIMARY KEY (id);


--
-- Name: notification_settings notification_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_settings
    ADD CONSTRAINT notification_settings_pkey PRIMARY KEY (id);


--
-- Name: notification_settings notification_settings_tenant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_settings
    ADD CONSTRAINT notification_settings_tenant_id_key UNIQUE (tenant_id);


--
-- Name: nuvemshop_connections nuvemshop_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_connections
    ADD CONSTRAINT nuvemshop_connections_pkey PRIMARY KEY (id);


--
-- Name: nuvemshop_connections nuvemshop_connections_tenant_id_store_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_connections
    ADD CONSTRAINT nuvemshop_connections_tenant_id_store_id_key UNIQUE (tenant_id, store_id);


--
-- Name: nuvemshop_customers nuvemshop_customers_integration_id_nuvemshop_customer_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_customers
    ADD CONSTRAINT nuvemshop_customers_integration_id_nuvemshop_customer_id_key UNIQUE (integration_id, nuvemshop_customer_id);


--
-- Name: nuvemshop_customers nuvemshop_customers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_customers
    ADD CONSTRAINT nuvemshop_customers_pkey PRIMARY KEY (id);


--
-- Name: nuvemshop_lgpd_events nuvemshop_lgpd_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_lgpd_events
    ADD CONSTRAINT nuvemshop_lgpd_events_pkey PRIMARY KEY (id);


--
-- Name: nuvemshop_order_items nuvemshop_order_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_order_items
    ADD CONSTRAINT nuvemshop_order_items_pkey PRIMARY KEY (id);


--
-- Name: nuvemshop_orders nuvemshop_orders_integration_id_nuvemshop_order_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_orders
    ADD CONSTRAINT nuvemshop_orders_integration_id_nuvemshop_order_id_key UNIQUE (integration_id, nuvemshop_order_id);


--
-- Name: nuvemshop_orders nuvemshop_orders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_orders
    ADD CONSTRAINT nuvemshop_orders_pkey PRIMARY KEY (id);


--
-- Name: nuvemshop_products nuvemshop_products_integration_id_nuvemshop_product_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_products
    ADD CONSTRAINT nuvemshop_products_integration_id_nuvemshop_product_id_key UNIQUE (integration_id, nuvemshop_product_id);


--
-- Name: nuvemshop_products nuvemshop_products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_products
    ADD CONSTRAINT nuvemshop_products_pkey PRIMARY KEY (id);


--
-- Name: nuvemshop_sync_state nuvemshop_sync_state_integration_id_entity_type_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_sync_state
    ADD CONSTRAINT nuvemshop_sync_state_integration_id_entity_type_key UNIQUE (integration_id, entity_type);


--
-- Name: nuvemshop_sync_state nuvemshop_sync_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_sync_state
    ADD CONSTRAINT nuvemshop_sync_state_pkey PRIMARY KEY (id);


--
-- Name: nuvemshop_webhook_events nuvemshop_webhook_events_dedupe_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_webhook_events
    ADD CONSTRAINT nuvemshop_webhook_events_dedupe_key_key UNIQUE (dedupe_key);


--
-- Name: nuvemshop_webhook_events nuvemshop_webhook_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_webhook_events
    ADD CONSTRAINT nuvemshop_webhook_events_pkey PRIMARY KEY (id);


--
-- Name: oauth_states oauth_states_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_states
    ADD CONSTRAINT oauth_states_pkey PRIMARY KEY (id);


--
-- Name: oauth_states oauth_states_state_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.oauth_states
    ADD CONSTRAINT oauth_states_state_key UNIQUE (state);


--
-- Name: order_notification_configs order_notification_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_notification_configs
    ADD CONSTRAINT order_notification_configs_pkey PRIMARY KEY (id);


--
-- Name: order_notification_executions order_notification_executions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_notification_executions
    ADD CONSTRAINT order_notification_executions_pkey PRIMARY KEY (id);


--
-- Name: order_notification_status_rules order_notification_status_rules_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_notification_status_rules
    ADD CONSTRAINT order_notification_status_rules_pkey PRIMARY KEY (id);


--
-- Name: outbound_queue outbound_queue_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbound_queue
    ADD CONSTRAINT outbound_queue_pkey PRIMARY KEY (id);


--
-- Name: presale_pages presale_pages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.presale_pages
    ADD CONSTRAINT presale_pages_pkey PRIMARY KEY (id);


--
-- Name: presale_pages presale_pages_slug_mode_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.presale_pages
    ADD CONSTRAINT presale_pages_slug_mode_key UNIQUE (slug, mode);


--
-- Name: presale_signups presale_signups_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.presale_signups
    ADD CONSTRAINT presale_signups_pkey PRIMARY KEY (id);


--
-- Name: profiles profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);


--
-- Name: profiles profiles_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_user_id_key UNIQUE (user_id);


--
-- Name: profit_fixed_costs profit_fixed_costs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profit_fixed_costs
    ADD CONSTRAINT profit_fixed_costs_pkey PRIMARY KEY (id);


--
-- Name: profit_payment_fees profit_payment_fees_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profit_payment_fees
    ADD CONSTRAINT profit_payment_fees_pkey PRIMARY KEY (id);


--
-- Name: profit_settings profit_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profit_settings
    ADD CONSTRAINT profit_settings_pkey PRIMARY KEY (tenant_id);


--
-- Name: profit_shipping_costs profit_shipping_costs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profit_shipping_costs
    ADD CONSTRAINT profit_shipping_costs_pkey PRIMARY KEY (id);


--
-- Name: public_rate_limits public_rate_limits_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.public_rate_limits
    ADD CONSTRAINT public_rate_limits_pkey PRIMARY KEY (bucket, window_start);


--
-- Name: push_outbox push_outbox_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_outbox
    ADD CONSTRAINT push_outbox_pkey PRIMARY KEY (id);


--
-- Name: push_subscriptions push_subscriptions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_pkey PRIMARY KEY (id);


--
-- Name: quick_replies quick_replies_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quick_replies
    ADD CONSTRAINT quick_replies_pkey PRIMARY KEY (id);


--
-- Name: reactivation_configs reactivation_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reactivation_configs
    ADD CONSTRAINT reactivation_configs_pkey PRIMARY KEY (id);


--
-- Name: reactivation_cycle_steps reactivation_cycle_steps_config_id_step_number_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reactivation_cycle_steps
    ADD CONSTRAINT reactivation_cycle_steps_config_id_step_number_key UNIQUE (config_id, step_number);


--
-- Name: reactivation_cycle_steps reactivation_cycle_steps_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reactivation_cycle_steps
    ADD CONSTRAINT reactivation_cycle_steps_pkey PRIMARY KEY (id);


--
-- Name: reactivation_executions reactivation_executions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reactivation_executions
    ADD CONSTRAINT reactivation_executions_pkey PRIMARY KEY (id);


--
-- Name: receptionist_configs receptionist_configs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receptionist_configs
    ADD CONSTRAINT receptionist_configs_pkey PRIMARY KEY (id);


--
-- Name: receptionist_configs receptionist_configs_tenant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receptionist_configs
    ADD CONSTRAINT receptionist_configs_tenant_id_key UNIQUE (tenant_id);


--
-- Name: rfm_alerts rfm_alerts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_alerts
    ADD CONSTRAINT rfm_alerts_pkey PRIMARY KEY (id);


--
-- Name: rfm_audience_members rfm_audience_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_audience_members
    ADD CONSTRAINT rfm_audience_members_pkey PRIMARY KEY (id);


--
-- Name: rfm_audiences rfm_audiences_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_audiences
    ADD CONSTRAINT rfm_audiences_pkey PRIMARY KEY (id);


--
-- Name: rfm_history_daily rfm_history_daily_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_history_daily
    ADD CONSTRAINT rfm_history_daily_pkey PRIMARY KEY (integration_id, reference_date, segment_name);


--
-- Name: rfm_segment_changes rfm_segment_changes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_segment_changes
    ADD CONSTRAINT rfm_segment_changes_pkey PRIMARY KEY (id);


--
-- Name: rfm_settings rfm_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_settings
    ADD CONSTRAINT rfm_settings_pkey PRIMARY KEY (integration_id);


--
-- Name: shipping_label_prints shipping_label_prints_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipping_label_prints
    ADD CONSTRAINT shipping_label_prints_pkey PRIMARY KEY (id);


--
-- Name: short_links short_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.short_links
    ADD CONSTRAINT short_links_pkey PRIMARY KEY (code);


--
-- Name: tags tags_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_pkey PRIMARY KEY (id);


--
-- Name: team_invites team_invites_invite_token_hash_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_invites
    ADD CONSTRAINT team_invites_invite_token_hash_unique UNIQUE (invite_token_hash);


--
-- Name: team_invites team_invites_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_invites
    ADD CONSTRAINT team_invites_pkey PRIMARY KEY (id);


--
-- Name: team_members team_members_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_members
    ADD CONSTRAINT team_members_pkey PRIMARY KEY (id);


--
-- Name: team_members team_members_tenant_id_user_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_members
    ADD CONSTRAINT team_members_tenant_id_user_id_key UNIQUE (tenant_id, user_id);


--
-- Name: tenant_ai_credentials tenant_ai_credentials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_ai_credentials
    ADD CONSTRAINT tenant_ai_credentials_pkey PRIMARY KEY (id);


--
-- Name: tenant_ai_credentials tenant_ai_credentials_tenant_provider_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_ai_credentials
    ADD CONSTRAINT tenant_ai_credentials_tenant_provider_unique UNIQUE (tenant_id, provider);


--
-- Name: tenant_api_keys tenant_api_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_api_keys
    ADD CONSTRAINT tenant_api_keys_pkey PRIMARY KEY (id);


--
-- Name: tenant_business_profiles tenant_business_profiles_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_business_profiles
    ADD CONSTRAINT tenant_business_profiles_pkey PRIMARY KEY (tenant_id);


--
-- Name: tenant_knowledge_docs tenant_knowledge_docs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_knowledge_docs
    ADD CONSTRAINT tenant_knowledge_docs_pkey PRIMARY KEY (id);


--
-- Name: tenant_tokens tenant_tokens_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_tokens
    ADD CONSTRAINT tenant_tokens_pkey PRIMARY KEY (id);


--
-- Name: tenant_tokens tenant_tokens_tenant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_tokens
    ADD CONSTRAINT tenant_tokens_tenant_id_key UNIQUE (tenant_id);


--
-- Name: tenant_webhooks tenant_webhooks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_webhooks
    ADD CONSTRAINT tenant_webhooks_pkey PRIMARY KEY (id);


--
-- Name: tenant_whitelabel tenant_whitelabel_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_whitelabel
    ADD CONSTRAINT tenant_whitelabel_pkey PRIMARY KEY (id);


--
-- Name: tenant_whitelabel tenant_whitelabel_tenant_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_whitelabel
    ADD CONSTRAINT tenant_whitelabel_tenant_id_key UNIQUE (tenant_id);


--
-- Name: tenants tenants_owner_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenants
    ADD CONSTRAINT tenants_owner_id_key UNIQUE (owner_id);


--
-- Name: tenants tenants_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenants
    ADD CONSTRAINT tenants_pkey PRIMARY KEY (id);


--
-- Name: token_plans token_plans_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.token_plans
    ADD CONSTRAINT token_plans_pkey PRIMARY KEY (id);


--
-- Name: token_transactions token_transactions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.token_transactions
    ADD CONSTRAINT token_transactions_pkey PRIMARY KEY (id);


--
-- Name: presale_signups uq_presale_signup_email; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.presale_signups
    ADD CONSTRAINT uq_presale_signup_email UNIQUE (page_id, email);


--
-- Name: profit_payment_fees uq_profit_payment_fees; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profit_payment_fees
    ADD CONSTRAINT uq_profit_payment_fees UNIQUE (tenant_id, source, method_code);


--
-- Name: profit_shipping_costs uq_profit_shipping_costs; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profit_shipping_costs
    ADD CONSTRAINT uq_profit_shipping_costs UNIQUE (tenant_id, source, method_code);


--
-- Name: push_subscriptions uq_push_subscriptions_user_endpoint; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT uq_push_subscriptions_user_endpoint UNIQUE (user_id, endpoint);


--
-- Name: shipping_label_prints uq_shipping_label_prints; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipping_label_prints
    ADD CONSTRAINT uq_shipping_label_prints UNIQUE (tenant_id, provider, external_id);


--
-- Name: webhook_events webhook_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_events
    ADD CONSTRAINT webhook_events_pkey PRIMARY KEY (id);


--
-- Name: whatsapp_channels whatsapp_channels_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_channels
    ADD CONSTRAINT whatsapp_channels_pkey PRIMARY KEY (id);


--
-- Name: whatsapp_health_alerts whatsapp_health_alerts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_health_alerts
    ADD CONSTRAINT whatsapp_health_alerts_pkey PRIMARY KEY (id);


--
-- Name: whatsapp_send_pace whatsapp_send_pace_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_send_pace
    ADD CONSTRAINT whatsapp_send_pace_pkey PRIMARY KEY (instance_name);


--
-- Name: bling_connections_tenant_id_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX bling_connections_tenant_id_idx ON public.bling_connections USING btree (tenant_id);


--
-- Name: cashback_credits_coupon_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cashback_credits_coupon_idx ON public.cashback_credits USING btree (coupon_id) WHERE (coupon_id IS NOT NULL);


--
-- Name: cashback_credits_customer_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cashback_credits_customer_idx ON public.cashback_credits USING btree (tenant_id, customer_key);


--
-- Name: cashback_credits_due_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cashback_credits_due_idx ON public.cashback_credits USING btree (release_at) WHERE (status = 'pending'::text);


--
-- Name: cashback_credits_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX cashback_credits_tenant_idx ON public.cashback_credits USING btree (tenant_id, created_at DESC);


--
-- Name: cashback_reminders_coupon_number_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX cashback_reminders_coupon_number_unique ON public.cashback_reminders USING btree (coupon_id, reminder_number);


--
-- Name: conversations_csat_token_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX conversations_csat_token_idx ON public.conversations USING btree (csat_token);


--
-- Name: generated_coupons_cashback_order_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX generated_coupons_cashback_order_unique ON public.generated_coupons USING btree (tenant_id, order_id) WHERE ((origin_type = 'cashback'::text) AND (order_id IS NOT NULL));


--
-- Name: generated_coupons_integration_code_uniq; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX generated_coupons_integration_code_uniq ON public.generated_coupons USING btree (integration_id, coupon_code);


--
-- Name: idx_abandon_sends_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_abandon_sends_tenant ON public.abandonment_flow_sends USING btree (tenant_id, created_at DESC);


--
-- Name: idx_ai_agents_agent_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_agents_agent_type ON public.ai_agents USING btree (tenant_id, agent_type);


--
-- Name: idx_ai_provider_health_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_provider_health_tenant ON public.ai_provider_health USING btree (tenant_id);


--
-- Name: idx_ai_usage_logs_provider; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_usage_logs_provider ON public.ai_usage_logs USING btree (tenant_id, provider);


--
-- Name: idx_ai_usage_logs_tenant_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ai_usage_logs_tenant_created ON public.ai_usage_logs USING btree (tenant_id, created_at DESC);


--
-- Name: idx_birthday_configs_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_birthday_configs_integration_id ON public.birthday_configs USING btree (integration_id);


--
-- Name: idx_birthday_configs_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_birthday_configs_tenant_id ON public.birthday_configs USING btree (tenant_id);


--
-- Name: idx_birthday_executions_config_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_birthday_executions_config_id ON public.birthday_executions USING btree (config_id);


--
-- Name: idx_birthday_executions_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_birthday_executions_created_at ON public.birthday_executions USING btree (created_at DESC);


--
-- Name: idx_birthday_executions_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_birthday_executions_tenant_id ON public.birthday_executions USING btree (tenant_id);


--
-- Name: idx_bling_code_mappings_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_code_mappings_lookup ON public.bling_code_mappings USING btree (integration_id, mapping_type);


--
-- Name: idx_bling_connections_company_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_connections_company_id ON public.bling_connections USING btree (bling_company_id);


--
-- Name: idx_bling_customers_bling_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_customers_bling_id ON public.bling_customers USING btree (bling_id);


--
-- Name: idx_bling_customers_cpf_cnpj; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_customers_cpf_cnpj ON public.bling_customers USING btree (cpf_cnpj);


--
-- Name: idx_bling_customers_data_nascimento; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_customers_data_nascimento ON public.bling_customers USING btree (data_nascimento);


--
-- Name: idx_bling_customers_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_customers_integration_id ON public.bling_customers USING btree (integration_id);


--
-- Name: idx_bling_customers_nome; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_customers_nome ON public.bling_customers USING btree (nome);


--
-- Name: idx_bling_customers_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_customers_tenant_id ON public.bling_customers USING btree (tenant_id);


--
-- Name: idx_bling_formas_pagamento_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_formas_pagamento_tenant ON public.bling_formas_pagamento USING btree (tenant_id);


--
-- Name: idx_bling_order_items_order_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_order_items_order_id ON public.bling_order_items USING btree (order_id);


--
-- Name: idx_bling_order_items_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_order_items_tenant_id ON public.bling_order_items USING btree (tenant_id);


--
-- Name: idx_bling_orders_bling_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_orders_bling_id ON public.bling_orders USING btree (bling_id);


--
-- Name: idx_bling_orders_data_criacao; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_orders_data_criacao ON public.bling_orders USING btree (data_criacao DESC);


--
-- Name: idx_bling_orders_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_orders_integration_id ON public.bling_orders USING btree (integration_id);


--
-- Name: idx_bling_orders_loja_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_orders_loja_id ON public.bling_orders USING btree (loja_id);


--
-- Name: idx_bling_orders_situacao; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_orders_situacao ON public.bling_orders USING btree (situacao_nome);


--
-- Name: idx_bling_orders_tenant_cliente; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_orders_tenant_cliente ON public.bling_orders USING btree (tenant_id, cliente_id);


--
-- Name: idx_bling_orders_tenant_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_orders_tenant_email ON public.bling_orders USING btree (tenant_id, lower(btrim(cliente_email)));


--
-- Name: idx_bling_orders_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_orders_tenant_id ON public.bling_orders USING btree (tenant_id);


--
-- Name: idx_bling_products_bling_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_products_bling_id ON public.bling_products USING btree (bling_id);


--
-- Name: idx_bling_products_codigo; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_products_codigo ON public.bling_products USING btree (codigo);


--
-- Name: idx_bling_products_fornecedor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_products_fornecedor ON public.bling_products USING btree (fornecedor_id) WHERE (fornecedor_id IS NOT NULL);


--
-- Name: idx_bling_products_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_products_integration_id ON public.bling_products USING btree (integration_id);


--
-- Name: idx_bling_products_marca; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_products_marca ON public.bling_products USING btree (marca) WHERE (marca IS NOT NULL);


--
-- Name: idx_bling_products_ncm; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_products_ncm ON public.bling_products USING btree (ncm) WHERE (ncm IS NOT NULL);


--
-- Name: idx_bling_products_nome; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_products_nome ON public.bling_products USING btree (nome);


--
-- Name: idx_bling_products_produto_pai; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_products_produto_pai ON public.bling_products USING btree (produto_pai_id) WHERE (produto_pai_id IS NOT NULL);


--
-- Name: idx_bling_products_tenant_codigo; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_products_tenant_codigo ON public.bling_products USING btree (tenant_id, codigo);


--
-- Name: idx_bling_products_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_products_tenant_id ON public.bling_products USING btree (tenant_id);


--
-- Name: idx_bling_situacoes_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_situacoes_integration_id ON public.bling_situacoes USING btree (integration_id);


--
-- Name: idx_bling_situacoes_situacao_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_situacoes_situacao_id ON public.bling_situacoes USING btree (situacao_id);


--
-- Name: idx_bling_situacoes_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_situacoes_tenant_id ON public.bling_situacoes USING btree (tenant_id);


--
-- Name: idx_bling_sync_jobs_heartbeat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_sync_jobs_heartbeat ON public.bling_sync_jobs USING btree (last_heartbeat_at) WHERE (status = ANY (ARRAY['pending'::text, 'running'::text]));


--
-- Name: idx_bling_sync_jobs_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_sync_jobs_integration_id ON public.bling_sync_jobs USING btree (integration_id);


--
-- Name: idx_bling_sync_jobs_processor; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_sync_jobs_processor ON public.bling_sync_jobs USING btree (job_type, status, integration_id) WHERE (status = ANY (ARRAY['pending'::text, 'running'::text]));


--
-- Name: idx_bling_sync_jobs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_sync_jobs_status ON public.bling_sync_jobs USING btree (status);


--
-- Name: idx_bling_sync_jobs_sync_log_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_sync_jobs_sync_log_id ON public.bling_sync_jobs USING btree (sync_log_id);


--
-- Name: idx_bling_sync_jobs_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_sync_jobs_tenant_id ON public.bling_sync_jobs USING btree (tenant_id);


--
-- Name: idx_bling_sync_logs_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_sync_logs_integration_id ON public.bling_sync_logs USING btree (integration_id);


--
-- Name: idx_bling_sync_logs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_sync_logs_status ON public.bling_sync_logs USING btree (status);


--
-- Name: idx_bling_sync_logs_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_sync_logs_tenant_id ON public.bling_sync_logs USING btree (tenant_id);


--
-- Name: idx_bling_webhook_events_received; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_webhook_events_received ON public.bling_webhook_events USING btree (received_at DESC);


--
-- Name: idx_bling_webhook_events_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_webhook_events_status ON public.bling_webhook_events USING btree (status);


--
-- Name: idx_bling_webhook_events_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bling_webhook_events_tenant ON public.bling_webhook_events USING btree (tenant_id);


--
-- Name: idx_bulk_campaigns_ab_test_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bulk_campaigns_ab_test_id ON public.bulk_campaigns USING btree (ab_test_id) WHERE (ab_test_id IS NOT NULL);


--
-- Name: idx_bulk_campaigns_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bulk_campaigns_status ON public.bulk_campaigns USING btree (status);


--
-- Name: idx_bulk_campaigns_status_next_send; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bulk_campaigns_status_next_send ON public.bulk_campaigns USING btree (status, next_send_at) WHERE (status = 'processing'::text);


--
-- Name: idx_bulk_campaigns_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_bulk_campaigns_tenant_id ON public.bulk_campaigns USING btree (tenant_id);


--
-- Name: idx_campaign_contacts_campaign_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_campaign_contacts_campaign_id ON public.campaign_contacts USING btree (campaign_id);


--
-- Name: idx_campaign_contacts_reply_lookup; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_campaign_contacts_reply_lookup ON public.campaign_contacts USING btree (tenant_id, public.bulk_contact_phone_key(phone)) WHERE ((status = 'sent'::text) AND ((reply_status IS NULL) OR (reply_status = 'sending'::text)));


--
-- Name: idx_campaign_contacts_reply_scheduled; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_campaign_contacts_reply_scheduled ON public.campaign_contacts USING btree (campaign_id, replied_at) WHERE ((reply_status = 'scheduled'::text) OR ((reply_status = 'sending'::text) AND (reply_integration_id IS NOT NULL)));


--
-- Name: idx_campaign_contacts_sent_by_number; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_campaign_contacts_sent_by_number ON public.campaign_contacts USING btree (sent_integration_id, sent_at) WHERE (status = 'sent'::text);


--
-- Name: idx_campaign_contacts_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_campaign_contacts_status ON public.campaign_contacts USING btree (status);


--
-- Name: idx_campaign_contacts_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_campaign_contacts_tenant_id ON public.campaign_contacts USING btree (tenant_id);


--
-- Name: idx_cashback_configs_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cashback_configs_integration_id ON public.cashback_configs USING btree (integration_id);


--
-- Name: idx_cashback_configs_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cashback_configs_tenant ON public.cashback_configs USING btree (tenant_id);


--
-- Name: idx_cashback_executions_action; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cashback_executions_action ON public.cashback_executions USING btree (action_type);


--
-- Name: idx_cashback_executions_config; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cashback_executions_config ON public.cashback_executions USING btree (config_id);


--
-- Name: idx_cashback_executions_coupon; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cashback_executions_coupon ON public.cashback_executions USING btree (coupon_id);


--
-- Name: idx_cashback_executions_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cashback_executions_date ON public.cashback_executions USING btree (executed_at DESC);


--
-- Name: idx_cashback_reminders_coupon; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cashback_reminders_coupon ON public.cashback_reminders USING btree (coupon_id);


--
-- Name: idx_cashback_reminders_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_cashback_reminders_pending ON public.cashback_reminders USING btree (scheduled_date, status) WHERE (status = 'pending'::text);


--
-- Name: idx_chatbot_flow_edges_flow; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chatbot_flow_edges_flow ON public.chatbot_flow_edges USING btree (flow_id);


--
-- Name: idx_chatbot_flow_edges_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chatbot_flow_edges_source ON public.chatbot_flow_edges USING btree (source_node_id);


--
-- Name: idx_chatbot_flow_nodes_flow; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chatbot_flow_nodes_flow ON public.chatbot_flow_nodes USING btree (flow_id);


--
-- Name: idx_chatbot_flow_sessions_conv; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_chatbot_flow_sessions_conv ON public.chatbot_flow_sessions USING btree (conversation_id);


--
-- Name: idx_churn_triggers_config_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_churn_triggers_config_customer ON public.churn_campaign_triggers USING btree (config_id, customer_id, triggered_at);


--
-- Name: idx_circuit_breaker_state; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_circuit_breaker_state ON public.circuit_breaker_state USING btree (state);


--
-- Name: idx_circuit_breaker_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_circuit_breaker_tenant ON public.circuit_breaker_state USING btree (tenant_id);


--
-- Name: idx_contact_blocks_phone_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contact_blocks_phone_key ON public.contact_blocks USING btree (tenant_id, public.br_phone_key(phone_e164));


--
-- Name: idx_contact_blocks_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_contact_blocks_tenant ON public.contact_blocks USING btree (tenant_id);


--
-- Name: idx_conv_events_conversation; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conv_events_conversation ON public.conversation_events USING btree (conversation_id);


--
-- Name: idx_conv_events_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conv_events_tenant ON public.conversation_events USING btree (tenant_id);


--
-- Name: idx_conversations_channel; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conversations_channel ON public.conversations USING btree (channel_id);


--
-- Name: idx_conversations_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conversations_contact ON public.conversations USING btree (contact_id);


--
-- Name: idx_conversations_inbox; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conversations_inbox ON public.conversations USING btree (inbox_id);


--
-- Name: idx_conversations_kanban_column; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conversations_kanban_column ON public.conversations USING btree (kanban_column_id);


--
-- Name: idx_conversations_last_incoming_message; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conversations_last_incoming_message ON public.conversations USING btree (last_incoming_message_id) WHERE (last_incoming_message_id IS NOT NULL);


--
-- Name: idx_conversations_last_message_at_desc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conversations_last_message_at_desc ON public.conversations USING btree (tenant_id, last_message_at DESC NULLS LAST);


--
-- Name: idx_conversations_pending_ai_response; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conversations_pending_ai_response ON public.conversations USING btree (pending_ai_response_at) WHERE (pending_ai_response_at IS NOT NULL);


--
-- Name: idx_conversations_priority; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conversations_priority ON public.conversations USING btree (priority);


--
-- Name: idx_conversations_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conversations_source ON public.conversations USING btree (source);


--
-- Name: idx_conversations_tenant_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_conversations_tenant_status ON public.conversations USING btree (tenant_id, status);


--
-- Name: idx_crfm_cat_category; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crfm_cat_category ON public.customer_rfm_category_snapshots USING btree (category_name);


--
-- Name: idx_crfm_cat_integration_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crfm_cat_integration_date ON public.customer_rfm_category_snapshots USING btree (integration_id, reference_date);


--
-- Name: idx_crfm_cat_segment; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crfm_cat_segment ON public.customer_rfm_category_snapshots USING btree (segment_name);


--
-- Name: idx_crfm_cat_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crfm_cat_tenant ON public.customer_rfm_category_snapshots USING btree (tenant_id);


--
-- Name: idx_crm_segments_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_crm_segments_tenant ON public.crm_segments USING btree (tenant_id);


--
-- Name: idx_customer_tags_customer_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_customer_tags_customer_id ON public.customer_tags USING btree (customer_id);


--
-- Name: idx_customer_tags_tag_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_customer_tags_tag_id ON public.customer_tags USING btree (tag_id);


--
-- Name: idx_customer_tags_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_customer_tags_tenant_id ON public.customer_tags USING btree (tenant_id);


--
-- Name: idx_dead_letter_queue_correlation; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dead_letter_queue_correlation ON public.dead_letter_queue USING btree (correlation_id);


--
-- Name: idx_dead_letter_queue_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dead_letter_queue_source ON public.dead_letter_queue USING btree (source_queue);


--
-- Name: idx_dead_letter_queue_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dead_letter_queue_status ON public.dead_letter_queue USING btree (status);


--
-- Name: idx_dead_letter_queue_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_dead_letter_queue_tenant ON public.dead_letter_queue USING btree (tenant_id);


--
-- Name: idx_domain_events_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_domain_events_pending ON public.domain_events USING btree (created_at) WHERE (processed_at IS NULL);


--
-- Name: idx_domain_events_ref; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_domain_events_ref ON public.domain_events USING btree (tenant_id, ref_id, created_at DESC);


--
-- Name: idx_email_campaign_coupons_code; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaign_coupons_code ON public.email_campaign_coupons USING btree (code);


--
-- Name: idx_email_campaign_logs_campaign_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaign_logs_campaign_id ON public.email_campaign_logs USING btree (campaign_id);


--
-- Name: idx_email_campaign_logs_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaign_logs_created ON public.email_campaign_logs USING btree (created_at DESC);


--
-- Name: idx_email_campaign_logs_event_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaign_logs_event_type ON public.email_campaign_logs USING btree (tenant_id, event_type);


--
-- Name: idx_email_campaign_logs_recipient_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaign_logs_recipient_email ON public.email_campaign_logs USING btree (tenant_id, recipient_email);


--
-- Name: idx_email_campaign_logs_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaign_logs_tenant ON public.email_campaign_logs USING btree (tenant_id);


--
-- Name: idx_email_campaign_logs_tenant_campaign; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaign_logs_tenant_campaign ON public.email_campaign_logs USING btree (tenant_id, campaign_id);


--
-- Name: idx_email_campaign_logs_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaign_logs_type ON public.email_campaign_logs USING btree (event_type);


--
-- Name: idx_email_campaigns_ab_test_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaigns_ab_test_id ON public.email_campaigns USING btree (ab_test_id) WHERE (ab_test_id IS NOT NULL);


--
-- Name: idx_email_campaigns_flow; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaigns_flow ON public.email_campaigns USING btree (tenant_id, flow_kind) WHERE (flow_kind IS NOT NULL);


--
-- Name: idx_email_campaigns_is_archived; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaigns_is_archived ON public.email_campaigns USING btree (is_archived);


--
-- Name: idx_email_campaigns_scheduled; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaigns_scheduled ON public.email_campaigns USING btree (scheduled_at);


--
-- Name: idx_email_campaigns_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaigns_status ON public.email_campaigns USING btree (status);


--
-- Name: idx_email_campaigns_template; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaigns_template ON public.email_campaigns USING btree (template_id);


--
-- Name: idx_email_campaigns_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaigns_tenant ON public.email_campaigns USING btree (tenant_id);


--
-- Name: idx_email_campaigns_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_campaigns_type ON public.email_campaigns USING btree (campaign_type);


--
-- Name: idx_email_conversions_campaign; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_conversions_campaign ON public.email_campaign_conversions USING btree (campaign_id);


--
-- Name: idx_email_events_campaign; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_events_campaign ON public.email_events USING btree (campaign_id);


--
-- Name: idx_email_events_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_events_created ON public.email_events USING btree (created_at DESC);


--
-- Name: idx_email_events_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_events_email ON public.email_events USING btree (recipient_email);


--
-- Name: idx_email_events_recipient; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_events_recipient ON public.email_events USING btree (tenant_id, recipient_email);


--
-- Name: idx_email_events_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_events_tenant ON public.email_events USING btree (tenant_id);


--
-- Name: idx_email_events_tenant_type_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_events_tenant_type_created ON public.email_events USING btree (tenant_id, event_type, created_at);


--
-- Name: idx_email_events_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_events_type ON public.email_events USING btree (event_type);


--
-- Name: idx_email_integration_senders_integration; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_integration_senders_integration ON public.email_integration_senders USING btree (integration_id);


--
-- Name: idx_email_integration_senders_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_integration_senders_tenant ON public.email_integration_senders USING btree (tenant_id);


--
-- Name: idx_email_send_queue_next; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_send_queue_next ON public.email_send_queue USING btree (campaign_id, status, id);


--
-- Name: idx_email_suppression_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_suppression_email ON public.email_suppression_list USING btree (email);


--
-- Name: idx_email_suppression_reason; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_suppression_reason ON public.email_suppression_list USING btree (reason);


--
-- Name: idx_email_suppression_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_suppression_tenant ON public.email_suppression_list USING btree (tenant_id);


--
-- Name: idx_email_templates_system; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_templates_system ON public.email_templates USING btree (is_system);


--
-- Name: idx_email_templates_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_templates_tenant ON public.email_templates USING btree (tenant_id);


--
-- Name: idx_email_templates_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_templates_type ON public.email_templates USING btree (template_type);


--
-- Name: idx_email_unsubscribe_tokens_recipient_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_unsubscribe_tokens_recipient_email ON public.email_unsubscribe_tokens USING btree (tenant_id, recipient_email);


--
-- Name: idx_email_unsubscribe_tokens_tenant_campaign; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_email_unsubscribe_tokens_tenant_campaign ON public.email_unsubscribe_tokens USING btree (tenant_id, campaign_id);


--
-- Name: idx_function_metrics_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_function_metrics_created ON public.function_metrics USING btree (created_at);


--
-- Name: idx_function_metrics_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_function_metrics_name ON public.function_metrics USING btree (function_name);


--
-- Name: idx_function_metrics_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_function_metrics_status ON public.function_metrics USING btree (status);


--
-- Name: idx_function_metrics_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_function_metrics_tenant ON public.function_metrics USING btree (tenant_id);


--
-- Name: idx_gads_changes_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_gads_changes_time ON public.google_ads_changes USING btree (account_id, changed_at DESC);


--
-- Name: idx_gads_keywords_cost; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_gads_keywords_cost ON public.google_ads_keywords USING btree (account_id, cost_micros DESC);


--
-- Name: idx_gads_products_cost; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_gads_products_cost ON public.google_ads_products USING btree (account_id, cost_micros DESC);


--
-- Name: idx_gads_search_terms_cost; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_gads_search_terms_cost ON public.google_ads_search_terms USING btree (account_id, cost_micros DESC);


--
-- Name: idx_gads_search_terms_term; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_gads_search_terms_term ON public.google_ads_search_terms USING btree (account_id, search_term);


--
-- Name: idx_generated_coupons_config; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_generated_coupons_config ON public.generated_coupons USING btree (config_id);


--
-- Name: idx_generated_coupons_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_generated_coupons_integration_id ON public.generated_coupons USING btree (integration_id);


--
-- Name: idx_generated_coupons_li_coupon_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_generated_coupons_li_coupon_id ON public.generated_coupons USING btree (li_coupon_id);


--
-- Name: idx_generated_coupons_origin; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_generated_coupons_origin ON public.generated_coupons USING btree (tenant_id, origin_type, created_at DESC);


--
-- Name: idx_generated_coupons_source; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_generated_coupons_source ON public.generated_coupons USING btree (source);


--
-- Name: idx_generated_coupons_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_generated_coupons_tenant ON public.generated_coupons USING btree (tenant_id);


--
-- Name: idx_generated_coupons_used; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_generated_coupons_used ON public.generated_coupons USING btree (tenant_id, used_at) WHERE (used_at IS NOT NULL);


--
-- Name: idx_google_ads_account_budget_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_account_budget_tenant ON public.google_ads_account_budget USING btree (tenant_id);


--
-- Name: idx_google_ads_action_outcomes_account; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_action_outcomes_account ON public.google_ads_action_outcomes USING btree (account_id, applied_at DESC);


--
-- Name: idx_google_ads_action_outcomes_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_action_outcomes_tenant ON public.google_ads_action_outcomes USING btree (tenant_id);


--
-- Name: idx_google_ads_ad_groups_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_ad_groups_tenant ON public.google_ads_ad_groups USING btree (tenant_id);


--
-- Name: idx_google_ads_ads_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_ads_tenant ON public.google_ads_ads USING btree (tenant_id);


--
-- Name: idx_google_ads_asset_group_assets_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_asset_group_assets_tenant ON public.google_ads_asset_group_assets USING btree (tenant_id);


--
-- Name: idx_google_ads_asset_groups_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_asset_groups_tenant ON public.google_ads_asset_groups USING btree (tenant_id);


--
-- Name: idx_google_ads_audit_log_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_audit_log_tenant ON public.google_ads_audit_log USING btree (tenant_id, created_at DESC);


--
-- Name: idx_google_ads_bidding_strategies_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_bidding_strategies_tenant ON public.google_ads_bidding_strategies USING btree (tenant_id);


--
-- Name: idx_google_ads_campaign_conversions_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_campaign_conversions_tenant ON public.google_ads_campaign_conversions USING btree (tenant_id);


--
-- Name: idx_google_ads_campaign_daily_tenant_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_campaign_daily_tenant_date ON public.google_ads_campaign_daily USING btree (tenant_id, date DESC);


--
-- Name: idx_google_ads_campaigns_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_campaigns_tenant ON public.google_ads_campaigns USING btree (tenant_id, status);


--
-- Name: idx_google_ads_changes_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_changes_tenant ON public.google_ads_changes USING btree (tenant_id);


--
-- Name: idx_google_ads_conv_actions_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_conv_actions_tenant ON public.google_ads_conversion_actions USING btree (tenant_id);


--
-- Name: idx_google_ads_conv_monthly_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_conv_monthly_tenant ON public.google_ads_conversion_monthly USING btree (tenant_id);


--
-- Name: idx_google_ads_conversion_goals_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_conversion_goals_tenant ON public.google_ads_conversion_goals USING btree (tenant_id);


--
-- Name: idx_google_ads_demographics_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_demographics_tenant ON public.google_ads_demographics USING btree (tenant_id);


--
-- Name: idx_google_ads_device_monthly_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_device_monthly_tenant ON public.google_ads_device_monthly USING btree (tenant_id);


--
-- Name: idx_google_ads_geo_stats_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_geo_stats_tenant ON public.google_ads_geo_stats USING btree (tenant_id);


--
-- Name: idx_google_ads_google_recommendations_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_google_recommendations_tenant ON public.google_ads_google_recommendations USING btree (tenant_id);


--
-- Name: idx_google_ads_hour_stats_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_hour_stats_tenant ON public.google_ads_hour_stats USING btree (tenant_id);


--
-- Name: idx_google_ads_impression_share_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_impression_share_tenant ON public.google_ads_impression_share USING btree (tenant_id);


--
-- Name: idx_google_ads_keywords_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_keywords_tenant ON public.google_ads_keywords USING btree (tenant_id);


--
-- Name: idx_google_ads_landing_pages_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_landing_pages_tenant ON public.google_ads_landing_pages USING btree (tenant_id);


--
-- Name: idx_google_ads_negatives_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_negatives_tenant ON public.google_ads_negatives USING btree (tenant_id);


--
-- Name: idx_google_ads_offline_conv_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_offline_conv_status ON public.google_ads_offline_conversions USING btree (account_id, status);


--
-- Name: idx_google_ads_offline_conv_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_offline_conv_tenant ON public.google_ads_offline_conversions USING btree (tenant_id);


--
-- Name: idx_google_ads_products_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_products_tenant ON public.google_ads_products USING btree (tenant_id);


--
-- Name: idx_google_ads_recommendations_tenant_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_recommendations_tenant_status ON public.google_ads_recommendations USING btree (tenant_id, status, created_at DESC);


--
-- Name: idx_google_ads_search_terms_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_search_terms_tenant ON public.google_ads_search_terms USING btree (tenant_id);


--
-- Name: idx_google_ads_unit_economics_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_unit_economics_tenant ON public.google_ads_unit_economics USING btree (tenant_id);


--
-- Name: idx_google_ads_user_lists_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_google_ads_user_lists_tenant ON public.google_ads_user_lists USING btree (tenant_id);


--
-- Name: idx_ig_capabilities_channel; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_ig_capabilities_channel ON public.instagram_channel_capabilities USING btree (channel_id);


--
-- Name: idx_ig_capabilities_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_capabilities_tenant ON public.instagram_channel_capabilities USING btree (tenant_id);


--
-- Name: idx_ig_channels_ig_user; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_ig_channels_ig_user ON public.instagram_channels USING btree (ig_user_id);


--
-- Name: idx_ig_channels_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_channels_tenant ON public.instagram_channels USING btree (tenant_id);


--
-- Name: idx_ig_contact_pauses_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_contact_pauses_contact ON public.instagram_contact_pauses USING btree (contact_id, channel_id);


--
-- Name: idx_ig_contact_tags_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_contact_tags_contact ON public.instagram_contact_tags USING btree (contact_id);


--
-- Name: idx_ig_contact_tags_tag; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_contact_tags_tag ON public.instagram_contact_tags USING btree (tag_id);


--
-- Name: idx_ig_contacts_channel; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_contacts_channel ON public.instagram_contacts USING btree (channel_id);


--
-- Name: idx_ig_contacts_channel_igsid; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_ig_contacts_channel_igsid ON public.instagram_contacts USING btree (channel_id, igsid);


--
-- Name: idx_ig_contacts_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_contacts_tenant ON public.instagram_contacts USING btree (tenant_id);


--
-- Name: idx_ig_contacts_username; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_contacts_username ON public.instagram_contacts USING btree (instagram_username);


--
-- Name: idx_ig_events_channel; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_events_channel ON public.instagram_event_log USING btree (channel_id);


--
-- Name: idx_ig_events_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_events_tenant ON public.instagram_event_log USING btree (tenant_id);


--
-- Name: idx_ig_events_time; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_events_time ON public.instagram_event_log USING btree (event_time DESC);


--
-- Name: idx_ig_events_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_events_type ON public.instagram_event_log USING btree (event_type);


--
-- Name: idx_ig_flow_edges_version; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_flow_edges_version ON public.instagram_flow_edges USING btree (version_id);


--
-- Name: idx_ig_flow_nodes_version; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_flow_nodes_version ON public.instagram_flow_nodes USING btree (version_id);


--
-- Name: idx_ig_flow_run_steps_run; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_flow_run_steps_run ON public.instagram_flow_run_steps USING btree (run_id);


--
-- Name: idx_ig_flow_runs_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_flow_runs_contact ON public.instagram_flow_runs USING btree (contact_id);


--
-- Name: idx_ig_flow_runs_flow; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_flow_runs_flow ON public.instagram_flow_runs USING btree (flow_id);


--
-- Name: idx_ig_flow_runs_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_flow_runs_status ON public.instagram_flow_runs USING btree (status);


--
-- Name: idx_ig_flow_runs_thread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_flow_runs_thread ON public.instagram_flow_runs USING btree (thread_id);


--
-- Name: idx_ig_flow_versions_flow; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_flow_versions_flow ON public.instagram_flow_versions USING btree (flow_id);


--
-- Name: idx_ig_flows_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_flows_tenant ON public.instagram_flows USING btree (tenant_id, channel_id);


--
-- Name: idx_ig_messages_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_messages_created ON public.instagram_messages USING btree (created_at DESC);


--
-- Name: idx_ig_messages_provider_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_messages_provider_id ON public.instagram_messages USING btree (provider_message_id);


--
-- Name: idx_ig_messages_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_messages_tenant ON public.instagram_messages USING btree (tenant_id);


--
-- Name: idx_ig_messages_thread; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_messages_thread ON public.instagram_messages USING btree (thread_id);


--
-- Name: idx_ig_outbox_channel; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_outbox_channel ON public.instagram_outbox USING btree (channel_id);


--
-- Name: idx_ig_outbox_idempotency; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_ig_outbox_idempotency ON public.instagram_outbox USING btree (idempotency_key);


--
-- Name: idx_ig_outbox_send_after; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_outbox_send_after ON public.instagram_outbox USING btree (send_after) WHERE (status = 'queued'::public.instagram_outbox_status);


--
-- Name: idx_ig_outbox_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_outbox_status ON public.instagram_outbox USING btree (status) WHERE (status = ANY (ARRAY['queued'::public.instagram_outbox_status, 'processing'::public.instagram_outbox_status]));


--
-- Name: idx_ig_outbox_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_outbox_tenant ON public.instagram_outbox USING btree (tenant_id);


--
-- Name: idx_ig_tags_tenant_channel; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_tags_tenant_channel ON public.instagram_tags USING btree (tenant_id, channel_id);


--
-- Name: idx_ig_threads_channel; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_threads_channel ON public.instagram_threads USING btree (channel_id);


--
-- Name: idx_ig_threads_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_threads_contact ON public.instagram_threads USING btree (contact_id);


--
-- Name: idx_ig_threads_last_msg; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_threads_last_msg ON public.instagram_threads USING btree (last_message_at DESC);


--
-- Name: idx_ig_threads_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_threads_status ON public.instagram_threads USING btree (thread_status);


--
-- Name: idx_ig_threads_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_threads_tenant ON public.instagram_threads USING btree (tenant_id);


--
-- Name: idx_ig_trigger_rules_flow; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_trigger_rules_flow ON public.instagram_trigger_rules USING btree (flow_id);


--
-- Name: idx_ig_trigger_rules_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_trigger_rules_type ON public.instagram_trigger_rules USING btree (trigger_type, is_active);


--
-- Name: idx_ig_webhooks_channel; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_webhooks_channel ON public.instagram_webhook_deliveries USING btree (channel_id);


--
-- Name: idx_ig_webhooks_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_webhooks_created ON public.instagram_webhook_deliveries USING btree (created_at DESC);


--
-- Name: idx_ig_webhooks_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_webhooks_hash ON public.instagram_webhook_deliveries USING btree (event_hash);


--
-- Name: idx_ig_webhooks_processed; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_ig_webhooks_processed ON public.instagram_webhook_deliveries USING btree (processed);


--
-- Name: idx_inboxes_ai_agent_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_inboxes_ai_agent_id ON public.inboxes USING btree (ai_agent_id);


--
-- Name: idx_inboxes_channel; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_inboxes_channel ON public.inboxes USING btree (channel_id);


--
-- Name: idx_inboxes_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_inboxes_tenant ON public.inboxes USING btree (tenant_id);


--
-- Name: idx_instagram_trigger_rules_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_instagram_trigger_rules_integration_id ON public.instagram_trigger_rules USING btree (instagram_integration_id);


--
-- Name: idx_integrations_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_integrations_status ON public.integrations USING btree (status);


--
-- Name: idx_integrations_store_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_integrations_store_integration_id ON public.integrations USING btree (store_integration_id);


--
-- Name: idx_integrations_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_integrations_type ON public.integrations USING btree (type);


--
-- Name: idx_kanban_columns_tenant_position; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_kanban_columns_tenant_position ON public.kanban_columns USING btree (tenant_id, "position");


--
-- Name: idx_leads_created_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_leads_created_at ON public.leads USING btree (created_at DESC);


--
-- Name: idx_leads_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_leads_integration_id ON public.leads USING btree (integration_id);


--
-- Name: idx_leads_phone; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_leads_phone ON public.leads USING btree (phone);


--
-- Name: idx_leads_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_leads_tenant_id ON public.leads USING btree (tenant_id);


--
-- Name: idx_li_abandon_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_abandon_email ON public.li_abandonment_campaigns USING btree (tenant_id, lower(recipient_email));


--
-- Name: idx_li_abandon_tenant_kind; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_abandon_tenant_kind ON public.li_abandonment_campaigns USING btree (tenant_id, kind, flow_status, event_at DESC);


--
-- Name: idx_li_abandonment_released; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_abandonment_released ON public.li_abandonment_campaigns USING btree (tenant_id, kind) WHERE ((released_at IS NOT NULL) AND (flow_status = 'open'::text));


--
-- Name: idx_li_customers_doc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_customers_doc ON public.li_customers USING btree (doc);


--
-- Name: idx_li_customers_integration; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_customers_integration ON public.li_customers USING btree (integration_id);


--
-- Name: idx_li_customers_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_customers_key ON public.li_customers USING btree (tenant_id, public.customer_key(email, phone));


--
-- Name: idx_li_customers_remote_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_customers_remote_id ON public.li_customers USING btree (loja_integrada_customer_id);


--
-- Name: idx_li_customers_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_customers_tenant ON public.li_customers USING btree (tenant_id);


--
-- Name: idx_li_group_items_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_group_items_pending ON public.li_group_job_items USING btree (job_id) WHERE (status = 'pending'::text);


--
-- Name: idx_li_group_jobs_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_group_jobs_tenant ON public.li_group_jobs USING btree (tenant_id, created_at DESC);


--
-- Name: idx_li_newsletter_new; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_newsletter_new ON public.li_newsletter_subscribers USING btree (tenant_id, first_seen_at DESC) WHERE ((NOT is_baseline) AND (removed_at IS NULL));


--
-- Name: idx_li_newsletter_tenant_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_newsletter_tenant_email ON public.li_newsletter_subscribers USING btree (tenant_id, email);


--
-- Name: idx_li_order_items_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_order_items_order ON public.li_order_items USING btree (order_id);


--
-- Name: idx_li_order_items_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_order_items_tenant_id ON public.li_order_items USING btree (tenant_id);


--
-- Name: idx_li_orders_coupon_code; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_orders_coupon_code ON public.li_orders USING btree (integration_id, upper(btrim(((raw_json -> 'cupom_desconto'::text) ->> 'codigo'::text)))) WHERE (COALESCE(((raw_json -> 'cupom_desconto'::text) ->> 'codigo'::text), ''::text) <> ''::text);


--
-- Name: idx_li_orders_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_orders_created ON public.li_orders USING btree (created_at_remote DESC);


--
-- Name: idx_li_orders_customer_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_orders_customer_id ON public.li_orders USING btree (customer_id);


--
-- Name: idx_li_orders_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_orders_email ON public.li_orders USING btree (tenant_id, lower(btrim(((raw_json -> 'cliente'::text) ->> 'email'::text))), created_at_remote);


--
-- Name: idx_li_orders_integration; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_orders_integration ON public.li_orders USING btree (integration_id);


--
-- Name: idx_li_orders_number; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_orders_number ON public.li_orders USING btree (order_number);


--
-- Name: idx_li_orders_remote_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_orders_remote_id ON public.li_orders USING btree (loja_integrada_order_id);


--
-- Name: idx_li_orders_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_orders_status ON public.li_orders USING btree (tenant_id, status_name);


--
-- Name: idx_li_orders_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_orders_tenant ON public.li_orders USING btree (tenant_id);


--
-- Name: idx_li_orders_tenant_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_orders_tenant_created ON public.li_orders USING btree (tenant_id, created_at_remote);


--
-- Name: idx_li_outbox_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_outbox_pending ON public.li_marketing_outbox USING btree (next_attempt_at) WHERE (status = 'pending'::text);


--
-- Name: idx_li_products_integration; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_products_integration ON public.li_products USING btree (integration_id);


--
-- Name: idx_li_products_remote_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_products_remote_id ON public.li_products USING btree (loja_integrada_product_id);


--
-- Name: idx_li_products_sku; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_products_sku ON public.li_products USING btree (sku);


--
-- Name: idx_li_products_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_products_tenant ON public.li_products USING btree (tenant_id);


--
-- Name: idx_li_waitlist_tenant_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_waitlist_tenant_date ON public.li_waitlist_snapshots USING btree (tenant_id, snapshot_date DESC);


--
-- Name: idx_li_webhook_events_integration; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_webhook_events_integration ON public.li_webhook_events USING btree (integration_id);


--
-- Name: idx_li_webhook_events_received; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_webhook_events_received ON public.li_webhook_events USING btree (received_at DESC);


--
-- Name: idx_li_webhook_events_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_li_webhook_events_status ON public.li_webhook_events USING btree (status);


--
-- Name: idx_loyalty_points_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_loyalty_points_customer ON public.loyalty_points USING btree (integration_id, customer_external_id);


--
-- Name: idx_loyalty_points_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_loyalty_points_order ON public.loyalty_points USING btree (integration_id, order_id) WHERE (order_id IS NOT NULL);


--
-- Name: idx_loyalty_points_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_loyalty_points_tenant ON public.loyalty_points USING btree (tenant_id, integration_id);


--
-- Name: idx_me_auto_sync_next_sync; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_me_auto_sync_next_sync ON public.me_auto_sync_configs USING btree (next_sync_at) WHERE (is_active = true);


--
-- Name: idx_me_shipments_bling_order_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_me_shipments_bling_order_id ON public.me_shipments USING btree (bling_order_id);


--
-- Name: idx_me_shipments_external_order_number; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_me_shipments_external_order_number ON public.me_shipments USING btree (tenant_id, external_order_number);


--
-- Name: idx_me_shipments_integration_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_me_shipments_integration_id ON public.me_shipments USING btree (integration_id);


--
-- Name: idx_me_shipments_li_order_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_me_shipments_li_order_id ON public.me_shipments USING btree (li_order_id);


--
-- Name: idx_me_shipments_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_me_shipments_order ON public.me_shipments USING btree (order_id);


--
-- Name: idx_me_shipments_order_number; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_me_shipments_order_number ON public.me_shipments USING btree (order_number);


--
-- Name: idx_me_shipments_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_me_shipments_status ON public.me_shipments USING btree (status);


--
-- Name: idx_me_shipments_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_me_shipments_tenant ON public.me_shipments USING btree (tenant_id);


--
-- Name: idx_me_shipments_tracking; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_me_shipments_tracking ON public.me_shipments USING btree (tracking_code);


--
-- Name: idx_message_queue_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_message_queue_pending ON public.message_queue USING btree (status, next_retry_at) WHERE (status = ANY (ARRAY['pending'::text, 'processing'::text]));


--
-- Name: idx_message_queue_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_message_queue_tenant ON public.message_queue USING btree (tenant_id, created_at DESC);


--
-- Name: idx_messages_conversation; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_conversation ON public.messages USING btree (conversation_id);


--
-- Name: idx_messages_direction; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_direction ON public.messages USING btree (direction);


--
-- Name: idx_messages_provider_message_id_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_messages_provider_message_id_unique ON public.messages USING btree (provider_message_id) WHERE (provider_message_id IS NOT NULL);


--
-- Name: idx_messages_provider_msg; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_provider_msg ON public.messages USING btree (provider_message_id);


--
-- Name: idx_messages_tenant_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_tenant_created ON public.messages USING btree (tenant_id, created_at DESC);


--
-- Name: idx_messages_whatsapp_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_messages_whatsapp_id ON public.messages USING btree (((metadata ->> 'whatsapp_id'::text))) WHERE ((metadata ->> 'whatsapp_id'::text) IS NOT NULL);


--
-- Name: idx_nuvemshop_connections_store; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_connections_store ON public.nuvemshop_connections USING btree (store_id);


--
-- Name: idx_nuvemshop_connections_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_connections_tenant ON public.nuvemshop_connections USING btree (tenant_id);


--
-- Name: idx_nuvemshop_customers_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_customers_email ON public.nuvemshop_customers USING btree (email);


--
-- Name: idx_nuvemshop_customers_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_customers_tenant ON public.nuvemshop_customers USING btree (tenant_id);


--
-- Name: idx_nuvemshop_lgpd_events_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_lgpd_events_created ON public.nuvemshop_lgpd_events USING btree (created_at);


--
-- Name: idx_nuvemshop_lgpd_events_type; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_lgpd_events_type ON public.nuvemshop_lgpd_events USING btree (event_type);


--
-- Name: idx_nuvemshop_order_items_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_order_items_order ON public.nuvemshop_order_items USING btree (order_id);


--
-- Name: idx_nuvemshop_order_items_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_order_items_tenant ON public.nuvemshop_order_items USING btree (tenant_id);


--
-- Name: idx_nuvemshop_orders_created_remote; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_orders_created_remote ON public.nuvemshop_orders USING btree (created_at_remote);


--
-- Name: idx_nuvemshop_orders_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_orders_customer ON public.nuvemshop_orders USING btree (customer_id);


--
-- Name: idx_nuvemshop_orders_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_orders_status ON public.nuvemshop_orders USING btree (status);


--
-- Name: idx_nuvemshop_orders_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_orders_tenant ON public.nuvemshop_orders USING btree (tenant_id);


--
-- Name: idx_nuvemshop_products_sku; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_products_sku ON public.nuvemshop_products USING btree (sku);


--
-- Name: idx_nuvemshop_products_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_products_tenant ON public.nuvemshop_products USING btree (tenant_id);


--
-- Name: idx_nuvemshop_sync_state_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_sync_state_tenant ON public.nuvemshop_sync_state USING btree (tenant_id);


--
-- Name: idx_nuvemshop_sync_state_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_sync_state_updated ON public.nuvemshop_sync_state USING btree (updated_at);


--
-- Name: idx_nuvemshop_webhook_events_event; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_webhook_events_event ON public.nuvemshop_webhook_events USING btree (event);


--
-- Name: idx_nuvemshop_webhook_events_integration; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_webhook_events_integration ON public.nuvemshop_webhook_events USING btree (integration_id);


--
-- Name: idx_nuvemshop_webhook_events_received; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_nuvemshop_webhook_events_received ON public.nuvemshop_webhook_events USING btree (received_at);


--
-- Name: idx_oauth_states_expires_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_oauth_states_expires_at ON public.oauth_states USING btree (expires_at);


--
-- Name: idx_order_notification_configs_integration; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_notification_configs_integration ON public.order_notification_configs USING btree (integration_id);


--
-- Name: idx_order_notification_configs_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_notification_configs_tenant ON public.order_notification_configs USING btree (tenant_id);


--
-- Name: idx_order_notification_executions_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_notification_executions_created ON public.order_notification_executions USING btree (created_at DESC);


--
-- Name: idx_order_notification_executions_order; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_notification_executions_order ON public.order_notification_executions USING btree (order_id);


--
-- Name: idx_order_notification_executions_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_notification_executions_tenant ON public.order_notification_executions USING btree (tenant_id);


--
-- Name: idx_order_notification_status_rules_config; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_notification_status_rules_config ON public.order_notification_status_rules USING btree (config_id);


--
-- Name: idx_order_notification_status_rules_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_order_notification_status_rules_status ON public.order_notification_status_rules USING btree (status_name);


--
-- Name: idx_outbound_queue_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_outbound_queue_pending ON public.outbound_queue USING btree (status, next_retry_at) WHERE (status = ANY (ARRAY['pending'::text, 'failed'::text]));


--
-- Name: idx_outbound_queue_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_outbound_queue_tenant ON public.outbound_queue USING btree (tenant_id);


--
-- Name: idx_presale_pages_integration; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_presale_pages_integration ON public.presale_pages USING btree (integration_id);


--
-- Name: idx_presale_pages_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_presale_pages_tenant ON public.presale_pages USING btree (tenant_id);


--
-- Name: idx_presale_signups_tenant_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_presale_signups_tenant_created ON public.presale_signups USING btree (tenant_id, created_at DESC);


--
-- Name: idx_profiles_active_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_profiles_active_tenant ON public.profiles USING btree (active_tenant_id);


--
-- Name: idx_profit_fixed_costs_tenant_month; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_profit_fixed_costs_tenant_month ON public.profit_fixed_costs USING btree (tenant_id, starts_on);


--
-- Name: idx_public_rate_limits_window; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_public_rate_limits_window ON public.public_rate_limits USING btree (window_start);


--
-- Name: idx_reactivation_configs_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_reactivation_configs_tenant_id ON public.reactivation_configs USING btree (tenant_id);


--
-- Name: idx_reactivation_executions_config_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_reactivation_executions_config_id ON public.reactivation_executions USING btree (config_id);


--
-- Name: idx_reactivation_executions_tenant_id; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_reactivation_executions_tenant_id ON public.reactivation_executions USING btree (tenant_id);


--
-- Name: idx_rfm_alerts_tenant_read; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_alerts_tenant_read ON public.rfm_alerts USING btree (tenant_id, is_read, created_at DESC);


--
-- Name: idx_rfm_audience_members_audience; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_audience_members_audience ON public.rfm_audience_members USING btree (audience_id);


--
-- Name: idx_rfm_audience_members_snapshot; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_audience_members_snapshot ON public.rfm_audience_members USING btree (snapshot_id);


--
-- Name: idx_rfm_audiences_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_audiences_tenant ON public.rfm_audiences USING btree (tenant_id, integration_id);


--
-- Name: idx_rfm_history_daily_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_history_daily_tenant ON public.rfm_history_daily USING btree (tenant_id);


--
-- Name: idx_rfm_integration_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_integration_date ON public.customer_rfm_snapshots USING btree (integration_id, reference_date DESC);


--
-- Name: idx_rfm_predicted_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_predicted_date ON public.customer_rfm_snapshots USING btree (predicted_next_purchase_date) WHERE (predicted_next_purchase_date IS NOT NULL);


--
-- Name: idx_rfm_segment; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_segment ON public.customer_rfm_snapshots USING btree (integration_id, segment_name);


--
-- Name: idx_rfm_segment_changes_int_date; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_segment_changes_int_date ON public.rfm_segment_changes USING btree (integration_id, changed_on DESC);


--
-- Name: idx_rfm_segment_changes_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_segment_changes_tenant ON public.rfm_segment_changes USING btree (tenant_id);


--
-- Name: idx_rfm_settings_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_settings_tenant ON public.rfm_settings USING btree (tenant_id);


--
-- Name: idx_rfm_snap_key; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_snap_key ON public.customer_rfm_snapshots USING btree (tenant_id, public.customer_key(customer_email, customer_phone), reference_date DESC);


--
-- Name: idx_rfm_snap_window_group; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_snap_window_group ON public.customer_rfm_snapshots USING btree (integration_id, in_window, priority_group, revenue_total DESC);


--
-- Name: idx_rfm_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_rfm_tenant ON public.customer_rfm_snapshots USING btree (tenant_id);


--
-- Name: idx_short_links_expires; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_short_links_expires ON public.short_links USING btree (expires_at);


--
-- Name: idx_short_links_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_short_links_tenant ON public.short_links USING btree (tenant_id);


--
-- Name: idx_tags_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_tags_tenant ON public.tags USING btree (tenant_id);


--
-- Name: idx_team_invites_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_team_invites_tenant ON public.team_invites USING btree (tenant_id);


--
-- Name: idx_team_invites_token_hash; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_team_invites_token_hash ON public.team_invites USING btree (invite_token_hash) WHERE (invite_token_hash IS NOT NULL);


--
-- Name: idx_tenant_ai_credentials_one_default; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_tenant_ai_credentials_one_default ON public.tenant_ai_credentials USING btree (tenant_id) WHERE (is_default = true);


--
-- Name: idx_touches_email; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_touches_email ON public.customer_touches USING btree (tenant_id, email, sent_at DESC) WHERE (email IS NOT NULL);


--
-- Name: idx_touches_phone; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_touches_phone ON public.customer_touches USING btree (tenant_id, phone, sent_at DESC) WHERE (phone IS NOT NULL);


--
-- Name: idx_touches_sent_at; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_touches_sent_at ON public.customer_touches USING btree (sent_at);


--
-- Name: idx_webhook_events_idempotency; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX idx_webhook_events_idempotency ON public.webhook_events USING btree (provider, provider_message_id) WHERE (provider_message_id IS NOT NULL);


--
-- Name: idx_webhook_events_status; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_webhook_events_status ON public.webhook_events USING btree (processing_status);


--
-- Name: idx_webhook_events_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_webhook_events_tenant ON public.webhook_events USING btree (tenant_id);


--
-- Name: idx_whatsapp_channels_tenant; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_whatsapp_channels_tenant ON public.whatsapp_channels USING btree (tenant_id);


--
-- Name: idx_whatsapp_health_alerts_tenant_open; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX idx_whatsapp_health_alerts_tenant_open ON public.whatsapp_health_alerts USING btree (tenant_id, created_at DESC) WHERE (resolved_at IS NULL);


--
-- Name: ix_push_outbox_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_push_outbox_created ON public.push_outbox USING btree (created_at);


--
-- Name: ix_push_outbox_pending; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_push_outbox_pending ON public.push_outbox USING btree (not_before) WHERE (sent_at IS NULL);


--
-- Name: ix_push_outbox_tag_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX ix_push_outbox_tag_recent ON public.push_outbox USING btree (tag, created_at DESC) WHERE (tag IS NOT NULL);


--
-- Name: tenant_knowledge_docs_fts_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tenant_knowledge_docs_fts_idx ON public.tenant_knowledge_docs USING gin (fts);


--
-- Name: tenant_knowledge_docs_tenant_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tenant_knowledge_docs_tenant_idx ON public.tenant_knowledge_docs USING btree (tenant_id) WHERE is_active;


--
-- Name: uniq_chatbot_flow_sessions_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uniq_chatbot_flow_sessions_active ON public.chatbot_flow_sessions USING btree (conversation_id) WHERE (is_active = true);


--
-- Name: uq_birthday_once_per_person_day; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_birthday_once_per_person_day ON public.birthday_executions USING btree (tenant_id, run_day, person_key) WHERE ((person_key IS NOT NULL) AND (run_day IS NOT NULL) AND (status = ANY (ARRAY['pending'::text, 'sent'::text])));


--
-- Name: uq_google_ads_recommendations_dedupe; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_google_ads_recommendations_dedupe ON public.google_ads_recommendations USING btree (account_id, dedupe_key);


--
-- Name: uq_order_notif_exec_once; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_order_notif_exec_once ON public.order_notification_executions USING btree (config_id, order_number, channel, kind, status_name);


--
-- Name: uq_push_outbox_dedupe; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_push_outbox_dedupe ON public.push_outbox USING btree (dedupe_key);


--
-- Name: uq_reactivation_exec_attempt; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_reactivation_exec_attempt ON public.reactivation_executions USING btree (config_id, customer_key, last_order_date, attempt_no) WHERE (customer_key IS NOT NULL);


--
-- Name: uq_rfm_category_snapshot_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_rfm_category_snapshot_customer ON public.customer_rfm_category_snapshots USING btree (integration_id, customer_id, category_name);


--
-- Name: uq_rfm_snapshot_customer; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_rfm_snapshot_customer ON public.customer_rfm_snapshots USING btree (integration_id, customer_id);


--
-- Name: uq_whatsapp_health_alert_open; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX uq_whatsapp_health_alert_open ON public.whatsapp_health_alerts USING btree (integration_id, kind) WHERE (resolved_at IS NULL);


--
-- Name: ux_conversations_one_open_per_contact_source; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_conversations_one_open_per_contact_source ON public.conversations USING btree (tenant_id, contact_id, source) WHERE ((closed_at IS NULL) AND ((status)::text = ANY ((ARRAY['bot'::character varying, 'open'::character varying, 'pending'::character varying])::text[])));


--
-- Name: ux_instagram_messages_provider_message_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_instagram_messages_provider_message_id ON public.instagram_messages USING btree (provider_message_id) WHERE (provider_message_id IS NOT NULL);


--
-- Name: ux_instagram_threads_channel_contact; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_instagram_threads_channel_contact ON public.instagram_threads USING btree (channel_id, contact_id);


--
-- Name: ux_messages_client_message_id; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX ux_messages_client_message_id ON public.messages USING btree (conversation_id, ((metadata ->> 'client_message_id'::text))) WHERE ((metadata ->> 'client_message_id'::text) IS NOT NULL);


--
-- Name: cashback_exclusions cashback_exclusions_set_key; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER cashback_exclusions_set_key BEFORE INSERT OR UPDATE OF email, phone ON public.cashback_exclusions FOR EACH ROW EXECUTE FUNCTION public.cashback_exclusions_set_key();


--
-- Name: tenants on_tenant_created_tokens; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER on_tenant_created_tokens AFTER INSERT ON public.tenants FOR EACH ROW EXECUTE FUNCTION public.handle_new_tenant_tokens();


--
-- Name: abandonment_flows trg_abandonment_flow_enabled_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_abandonment_flow_enabled_at BEFORE INSERT OR UPDATE OF enabled ON public.abandonment_flows FOR EACH ROW EXECUTE FUNCTION public.set_abandonment_flow_enabled_at();


--
-- Name: bling_orders trg_bling_orders_situacao_nome; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_bling_orders_situacao_nome BEFORE INSERT OR UPDATE OF situacao_id, situacao_nome ON public.bling_orders FOR EACH ROW EXECUTE FUNCTION public.bling_orders_set_situacao_nome();


--
-- Name: bling_situacoes trg_bling_situacoes_propagate; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_bling_situacoes_propagate AFTER INSERT OR UPDATE OF nome ON public.bling_situacoes FOR EACH ROW EXECUTE FUNCTION public.bling_situacoes_propagate();


--
-- Name: chatbot_flows trg_chatbot_flows_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_chatbot_flows_updated_at BEFORE UPDATE ON public.chatbot_flows FOR EACH ROW EXECUTE FUNCTION public.update_chatbot_flows_updated_at();


--
-- Name: email_events trg_email_event_campaign_stats; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_email_event_campaign_stats AFTER INSERT ON public.email_events FOR EACH ROW EXECUTE FUNCTION public.update_campaign_stats_on_event();


--
-- Name: li_orders trg_emit_order_ingested; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_emit_order_ingested AFTER INSERT OR UPDATE ON public.li_orders FOR EACH ROW EXECUTE FUNCTION public.emit_order_ingested();


--
-- Name: tenant_ai_credentials trg_encrypt_ai_credentials; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_encrypt_ai_credentials BEFORE INSERT OR UPDATE ON public.tenant_ai_credentials FOR EACH ROW EXECUTE FUNCTION public.encrypt_ai_credentials();


--
-- Name: bling_connections trg_encrypt_bling_tokens; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_encrypt_bling_tokens BEFORE INSERT OR UPDATE ON public.bling_connections FOR EACH ROW EXECUTE FUNCTION public.encrypt_bling_tokens();


--
-- Name: email_integrations trg_encrypt_email_smtp_password; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_encrypt_email_smtp_password BEFORE INSERT OR UPDATE ON public.email_integrations FOR EACH ROW EXECUTE FUNCTION public.encrypt_email_smtp_password();


--
-- Name: melhor_envio_tokens trg_encrypt_melhor_envio_tokens; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_encrypt_melhor_envio_tokens BEFORE INSERT OR UPDATE ON public.melhor_envio_tokens FOR EACH ROW EXECUTE FUNCTION public.encrypt_melhor_envio_tokens();


--
-- Name: nuvemshop_connections trg_encrypt_nuvemshop_tokens; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_encrypt_nuvemshop_tokens BEFORE INSERT OR UPDATE ON public.nuvemshop_connections FOR EACH ROW EXECUTE FUNCTION public.encrypt_nuvemshop_tokens();


--
-- Name: email_suppression_list trg_enqueue_li_unsubscribe; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_enqueue_li_unsubscribe AFTER INSERT ON public.email_suppression_list FOR EACH ROW EXECUTE FUNCTION public.enqueue_li_unsubscribe();


--
-- Name: li_orders trg_mark_coupon_redeemed; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_mark_coupon_redeemed AFTER INSERT OR UPDATE OF raw_json, status_id ON public.li_orders FOR EACH ROW EXECUTE FUNCTION public.mark_coupon_redeemed();


--
-- Name: me_shipments trg_me_shipments_link_order; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_me_shipments_link_order BEFORE INSERT OR UPDATE ON public.me_shipments FOR EACH ROW EXECUTE FUNCTION public.me_shipments_link_order();


--
-- Name: bling_orders trg_push_bling_sale; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_push_bling_sale AFTER INSERT ON public.bling_orders FOR EACH ROW EXECUTE FUNCTION public.push_enqueue_bling_sale();


--
-- Name: conversations trg_push_handoff; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_push_handoff AFTER INSERT OR UPDATE OF status ON public.conversations FOR EACH ROW WHEN ((((new.status)::text = 'pending'::text) AND (new.closed_at IS NULL))) EXECUTE FUNCTION public.push_enqueue_handoff();


--
-- Name: messages trg_push_inbound_message; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_push_inbound_message AFTER INSERT ON public.messages FOR EACH ROW WHEN (((new.direction = 'inbound'::text) AND ((new.sender_type)::text = 'contact'::text))) EXECUTE FUNCTION public.push_enqueue_inbound_message();


--
-- Name: li_orders trg_push_li_sale_insert; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_push_li_sale_insert AFTER INSERT ON public.li_orders FOR EACH ROW WHEN (public.push_li_order_notifies(new.status_name, new.raw_json)) EXECUTE FUNCTION public.push_enqueue_li_sale();


--
-- Name: li_orders trg_push_li_sale_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_push_li_sale_update AFTER UPDATE OF status_name, raw_json ON public.li_orders FOR EACH ROW WHEN ((public.push_li_order_notifies(new.status_name, new.raw_json) AND (NOT public.push_li_order_notifies(old.status_name, old.raw_json)))) EXECUTE FUNCTION public.push_enqueue_li_sale();


--
-- Name: push_outbox trg_push_outbox_kick; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_push_outbox_kick AFTER INSERT ON public.push_outbox REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public.push_outbox_kick();


--
-- Name: generated_coupons trg_set_coupon_origin; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_set_coupon_origin BEFORE INSERT ON public.generated_coupons FOR EACH ROW EXECUTE FUNCTION public.set_coupon_origin();


--
-- Name: messages trg_set_first_response_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_set_first_response_at AFTER INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION public.set_first_response_at();


--
-- Name: integrations trg_whatsapp_pace_on_reconnect; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER trg_whatsapp_pace_on_reconnect AFTER UPDATE OF status ON public.integrations FOR EACH ROW EXECUTE FUNCTION public.whatsapp_pace_on_reconnect();


--
-- Name: abandonment_flows update_abandonment_flows_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_abandonment_flows_updated_at BEFORE UPDATE ON public.abandonment_flows FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: ai_agents update_ai_agents_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_ai_agents_updated_at BEFORE UPDATE ON public.ai_agents FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: ai_assistant_configs update_ai_assistant_configs_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_ai_assistant_configs_updated_at BEFORE UPDATE ON public.ai_assistant_configs FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: ai_provider_health update_ai_provider_health_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_ai_provider_health_updated_at BEFORE UPDATE ON public.ai_provider_health FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: auto_messages update_auto_messages_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_auto_messages_updated_at BEFORE UPDATE ON public.auto_messages FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: birthday_configs update_birthday_configs_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_birthday_configs_updated_at BEFORE UPDATE ON public.birthday_configs FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: bling_code_mappings update_bling_code_mappings_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_bling_code_mappings_updated_at BEFORE UPDATE ON public.bling_code_mappings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: bling_connections update_bling_connections_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_bling_connections_updated_at BEFORE UPDATE ON public.bling_connections FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: bling_customers update_bling_customers_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_bling_customers_updated_at BEFORE UPDATE ON public.bling_customers FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: bling_orders update_bling_orders_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_bling_orders_updated_at BEFORE UPDATE ON public.bling_orders FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: bling_products update_bling_products_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_bling_products_updated_at BEFORE UPDATE ON public.bling_products FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: bling_sync_jobs update_bling_sync_jobs_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_bling_sync_jobs_updated_at BEFORE UPDATE ON public.bling_sync_jobs FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: bulk_campaigns update_bulk_campaigns_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_bulk_campaigns_updated_at BEFORE UPDATE ON public.bulk_campaigns FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: business_hours update_business_hours_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_business_hours_updated_at BEFORE UPDATE ON public.business_hours FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: cashback_credits update_cashback_credits_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_cashback_credits_updated_at BEFORE UPDATE ON public.cashback_credits FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: cashback_reminders update_cashback_reminders_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_cashback_reminders_updated_at BEFORE UPDATE ON public.cashback_reminders FOR EACH ROW EXECUTE FUNCTION public.update_li_updated_at_column();


--
-- Name: contacts update_contacts_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_contacts_updated_at BEFORE UPDATE ON public.contacts FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: conversations update_conversations_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_conversations_updated_at BEFORE UPDATE ON public.conversations FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: customer_rfm_category_snapshots update_crfm_category_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_crfm_category_updated_at BEFORE UPDATE ON public.customer_rfm_category_snapshots FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: crm_segments update_crm_segments_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_crm_segments_updated_at BEFORE UPDATE ON public.crm_segments FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: email_campaigns update_email_campaigns_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_email_campaigns_updated_at BEFORE UPDATE ON public.email_campaigns FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: email_integrations update_email_integrations_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_email_integrations_updated_at BEFORE UPDATE ON public.email_integrations FOR EACH ROW EXECUTE FUNCTION public.update_li_updated_at_column();


--
-- Name: email_suppression_list update_email_suppression_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_email_suppression_updated_at BEFORE UPDATE ON public.email_suppression_list FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: email_templates update_email_templates_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_email_templates_updated_at BEFORE UPDATE ON public.email_templates FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: google_ads_accounts update_google_ads_accounts_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_google_ads_accounts_updated_at BEFORE UPDATE ON public.google_ads_accounts FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: google_ads_campaign_targets update_google_ads_campaign_targets_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_google_ads_campaign_targets_updated_at BEFORE UPDATE ON public.google_ads_campaign_targets FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: google_ads_recommendations update_google_ads_recommendations_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_google_ads_recommendations_updated_at BEFORE UPDATE ON public.google_ads_recommendations FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: inboxes update_inboxes_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_inboxes_updated_at BEFORE UPDATE ON public.inboxes FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: instagram_channel_capabilities update_instagram_channel_capabilities_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_instagram_channel_capabilities_updated_at BEFORE UPDATE ON public.instagram_channel_capabilities FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: instagram_channels update_instagram_channels_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_instagram_channels_updated_at BEFORE UPDATE ON public.instagram_channels FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: instagram_contacts update_instagram_contacts_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_instagram_contacts_updated_at BEFORE UPDATE ON public.instagram_contacts FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: instagram_flows update_instagram_flows_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_instagram_flows_updated_at BEFORE UPDATE ON public.instagram_flows FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: instagram_messages update_instagram_messages_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_instagram_messages_updated_at BEFORE UPDATE ON public.instagram_messages FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: instagram_outbox update_instagram_outbox_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_instagram_outbox_updated_at BEFORE UPDATE ON public.instagram_outbox FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: instagram_threads update_instagram_threads_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_instagram_threads_updated_at BEFORE UPDATE ON public.instagram_threads FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: instagram_trigger_rules update_instagram_trigger_rules_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_instagram_trigger_rules_updated_at BEFORE UPDATE ON public.instagram_trigger_rules FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: integrations update_integrations_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_integrations_updated_at BEFORE UPDATE ON public.integrations FOR EACH ROW EXECUTE FUNCTION public.update_li_updated_at_column();


--
-- Name: kanban_columns update_kanban_columns_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_kanban_columns_updated_at BEFORE UPDATE ON public.kanban_columns FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: leads update_leads_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_leads_updated_at BEFORE UPDATE ON public.leads FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: me_auto_sync_configs update_me_auto_sync_configs_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_me_auto_sync_configs_updated_at BEFORE UPDATE ON public.me_auto_sync_configs FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: me_shipments update_me_shipments_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_me_shipments_updated_at BEFORE UPDATE ON public.me_shipments FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: melhor_envio_tokens update_melhor_envio_tokens_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_melhor_envio_tokens_updated_at BEFORE UPDATE ON public.melhor_envio_tokens FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: message_queue update_message_queue_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_message_queue_updated_at BEFORE UPDATE ON public.message_queue FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: notification_settings update_notification_settings_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_notification_settings_updated_at BEFORE UPDATE ON public.notification_settings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: profiles update_profiles_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: quick_replies update_quick_replies_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_quick_replies_updated_at BEFORE UPDATE ON public.quick_replies FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: receptionist_configs update_receptionist_configs_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_receptionist_configs_updated_at BEFORE UPDATE ON public.receptionist_configs FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: rfm_audiences update_rfm_audiences_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_rfm_audiences_updated_at BEFORE UPDATE ON public.rfm_audiences FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: customer_rfm_snapshots update_rfm_snapshots_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_rfm_snapshots_updated_at BEFORE UPDATE ON public.customer_rfm_snapshots FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: team_members update_team_members_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_team_members_updated_at BEFORE UPDATE ON public.team_members FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: tenant_ai_credentials update_tenant_ai_credentials_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_tenant_ai_credentials_updated_at BEFORE UPDATE ON public.tenant_ai_credentials FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: tenant_business_profiles update_tenant_business_profiles_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_tenant_business_profiles_updated_at BEFORE UPDATE ON public.tenant_business_profiles FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: tenant_knowledge_docs update_tenant_knowledge_docs_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_tenant_knowledge_docs_updated_at BEFORE UPDATE ON public.tenant_knowledge_docs FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: tenant_tokens update_tenant_tokens_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_tenant_tokens_updated_at BEFORE UPDATE ON public.tenant_tokens FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: tenants update_tenants_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_tenants_updated_at BEFORE UPDATE ON public.tenants FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: whatsapp_channels update_whatsapp_channels_updated_at; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER update_whatsapp_channels_updated_at BEFORE UPDATE ON public.whatsapp_channels FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();


--
-- Name: abandonment_flow_sends abandonment_flow_sends_abandonment_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.abandonment_flow_sends
    ADD CONSTRAINT abandonment_flow_sends_abandonment_id_fkey FOREIGN KEY (abandonment_id) REFERENCES public.li_abandonment_campaigns(id) ON DELETE CASCADE;


--
-- Name: abandonment_flow_sends abandonment_flow_sends_flow_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.abandonment_flow_sends
    ADD CONSTRAINT abandonment_flow_sends_flow_campaign_id_fkey FOREIGN KEY (flow_campaign_id) REFERENCES public.email_campaigns(id) ON DELETE SET NULL;


--
-- Name: abandonment_flow_sends abandonment_flow_sends_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.abandonment_flow_sends
    ADD CONSTRAINT abandonment_flow_sends_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: abandonment_flows abandonment_flows_email_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.abandonment_flows
    ADD CONSTRAINT abandonment_flows_email_integration_id_fkey FOREIGN KEY (email_integration_id) REFERENCES public.email_integrations(id) ON DELETE SET NULL;


--
-- Name: abandonment_flows abandonment_flows_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.abandonment_flows
    ADD CONSTRAINT abandonment_flows_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: abandonment_flows abandonment_flows_whatsapp_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.abandonment_flows
    ADD CONSTRAINT abandonment_flows_whatsapp_integration_id_fkey FOREIGN KEY (whatsapp_integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: ai_agent_column_assignments ai_agent_column_assignments_agent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agent_column_assignments
    ADD CONSTRAINT ai_agent_column_assignments_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES public.ai_agents(id) ON DELETE CASCADE;


--
-- Name: ai_agent_column_assignments ai_agent_column_assignments_column_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agent_column_assignments
    ADD CONSTRAINT ai_agent_column_assignments_column_id_fkey FOREIGN KEY (column_id) REFERENCES public.kanban_columns(id) ON DELETE CASCADE;


--
-- Name: ai_agent_column_assignments ai_agent_column_assignments_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agent_column_assignments
    ADD CONSTRAINT ai_agent_column_assignments_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: ai_agents ai_agents_after_verified_column_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agents
    ADD CONSTRAINT ai_agents_after_verified_column_id_fkey FOREIGN KEY (after_verified_column_id) REFERENCES public.kanban_columns(id);


--
-- Name: ai_agents ai_agents_cpf_max_attempts_column_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agents
    ADD CONSTRAINT ai_agents_cpf_max_attempts_column_id_fkey FOREIGN KEY (cpf_max_attempts_column_id) REFERENCES public.kanban_columns(id);


--
-- Name: ai_agents ai_agents_flow_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agents
    ADD CONSTRAINT ai_agents_flow_id_fkey FOREIGN KEY (flow_id) REFERENCES public.chatbot_flows(id) ON DELETE SET NULL;


--
-- Name: ai_agents ai_agents_human_transfer_column_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agents
    ADD CONSTRAINT ai_agents_human_transfer_column_id_fkey FOREIGN KEY (human_transfer_column_id) REFERENCES public.kanban_columns(id) ON DELETE SET NULL;


--
-- Name: ai_agents ai_agents_inactivity_target_column_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agents
    ADD CONSTRAINT ai_agents_inactivity_target_column_id_fkey FOREIGN KEY (inactivity_target_column_id) REFERENCES public.kanban_columns(id) ON DELETE SET NULL;


--
-- Name: ai_agents ai_agents_order_not_found_column_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agents
    ADD CONSTRAINT ai_agents_order_not_found_column_id_fkey FOREIGN KEY (order_not_found_column_id) REFERENCES public.kanban_columns(id);


--
-- Name: ai_agents ai_agents_store_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agents
    ADD CONSTRAINT ai_agents_store_integration_id_fkey FOREIGN KEY (store_integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: ai_agents ai_agents_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_agents
    ADD CONSTRAINT ai_agents_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: ai_assistant_configs ai_assistant_configs_default_ai_agent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_assistant_configs
    ADD CONSTRAINT ai_assistant_configs_default_ai_agent_id_fkey FOREIGN KEY (default_ai_agent_id) REFERENCES public.ai_agents(id) ON DELETE SET NULL;


--
-- Name: ai_provider_health ai_provider_health_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_provider_health
    ADD CONSTRAINT ai_provider_health_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: ai_usage_logs ai_usage_logs_agent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_usage_logs
    ADD CONSTRAINT ai_usage_logs_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES public.ai_agents(id) ON DELETE SET NULL;


--
-- Name: ai_usage_logs ai_usage_logs_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_usage_logs
    ADD CONSTRAINT ai_usage_logs_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE SET NULL;


--
-- Name: ai_usage_logs ai_usage_logs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ai_usage_logs
    ADD CONSTRAINT ai_usage_logs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: auto_messages auto_messages_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.auto_messages
    ADD CONSTRAINT auto_messages_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: birthday_configs birthday_configs_email_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.birthday_configs
    ADD CONSTRAINT birthday_configs_email_integration_id_fkey FOREIGN KEY (email_integration_id) REFERENCES public.email_integrations(id) ON DELETE SET NULL;


--
-- Name: birthday_configs birthday_configs_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.birthday_configs
    ADD CONSTRAINT birthday_configs_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: birthday_configs birthday_configs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.birthday_configs
    ADD CONSTRAINT birthday_configs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: birthday_configs birthday_configs_whatsapp_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.birthday_configs
    ADD CONSTRAINT birthday_configs_whatsapp_integration_id_fkey FOREIGN KEY (whatsapp_integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: birthday_executions birthday_executions_config_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.birthday_executions
    ADD CONSTRAINT birthday_executions_config_id_fkey FOREIGN KEY (config_id) REFERENCES public.birthday_configs(id) ON DELETE SET NULL;


--
-- Name: birthday_executions birthday_executions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.birthday_executions
    ADD CONSTRAINT birthday_executions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: bling_code_mappings bling_code_mappings_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_code_mappings
    ADD CONSTRAINT bling_code_mappings_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: bling_code_mappings bling_code_mappings_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_code_mappings
    ADD CONSTRAINT bling_code_mappings_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: bling_connections bling_connections_created_by_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_connections
    ADD CONSTRAINT bling_connections_created_by_user_id_fkey FOREIGN KEY (created_by_user_id) REFERENCES auth.users(id);


--
-- Name: bling_connections bling_connections_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_connections
    ADD CONSTRAINT bling_connections_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: bling_customers bling_customers_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_customers
    ADD CONSTRAINT bling_customers_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: bling_customers bling_customers_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_customers
    ADD CONSTRAINT bling_customers_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: bling_formas_pagamento bling_formas_pagamento_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_formas_pagamento
    ADD CONSTRAINT bling_formas_pagamento_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: bling_formas_pagamento bling_formas_pagamento_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_formas_pagamento
    ADD CONSTRAINT bling_formas_pagamento_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: bling_order_items bling_order_items_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_order_items
    ADD CONSTRAINT bling_order_items_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.bling_orders(id) ON DELETE CASCADE;


--
-- Name: bling_order_items bling_order_items_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_order_items
    ADD CONSTRAINT bling_order_items_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: bling_orders bling_orders_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_orders
    ADD CONSTRAINT bling_orders_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: bling_orders bling_orders_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_orders
    ADD CONSTRAINT bling_orders_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: bling_products bling_products_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_products
    ADD CONSTRAINT bling_products_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: bling_products bling_products_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_products
    ADD CONSTRAINT bling_products_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: bling_situacoes bling_situacoes_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_situacoes
    ADD CONSTRAINT bling_situacoes_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: bling_situacoes bling_situacoes_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_situacoes
    ADD CONSTRAINT bling_situacoes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: bling_sync_jobs bling_sync_jobs_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_sync_jobs
    ADD CONSTRAINT bling_sync_jobs_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: bling_sync_jobs bling_sync_jobs_sync_log_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_sync_jobs
    ADD CONSTRAINT bling_sync_jobs_sync_log_id_fkey FOREIGN KEY (sync_log_id) REFERENCES public.bling_sync_logs(id) ON DELETE CASCADE;


--
-- Name: bling_sync_jobs bling_sync_jobs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_sync_jobs
    ADD CONSTRAINT bling_sync_jobs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: bling_sync_logs bling_sync_logs_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_sync_logs
    ADD CONSTRAINT bling_sync_logs_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: bling_sync_logs bling_sync_logs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_sync_logs
    ADD CONSTRAINT bling_sync_logs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: bling_webhook_events bling_webhook_events_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bling_webhook_events
    ADD CONSTRAINT bling_webhook_events_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE SET NULL;


--
-- Name: bulk_campaigns bulk_campaigns_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bulk_campaigns
    ADD CONSTRAINT bulk_campaigns_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: bulk_campaigns bulk_campaigns_whatsapp_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.bulk_campaigns
    ADD CONSTRAINT bulk_campaigns_whatsapp_integration_id_fkey FOREIGN KEY (whatsapp_integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: business_hours business_hours_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.business_hours
    ADD CONSTRAINT business_hours_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: campaign_contacts campaign_contacts_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campaign_contacts
    ADD CONSTRAINT campaign_contacts_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.bulk_campaigns(id) ON DELETE CASCADE;


--
-- Name: campaign_contacts campaign_contacts_reply_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campaign_contacts
    ADD CONSTRAINT campaign_contacts_reply_conversation_id_fkey FOREIGN KEY (reply_conversation_id) REFERENCES public.conversations(id) ON DELETE SET NULL;


--
-- Name: campaign_contacts campaign_contacts_reply_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campaign_contacts
    ADD CONSTRAINT campaign_contacts_reply_integration_id_fkey FOREIGN KEY (reply_integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: campaign_contacts campaign_contacts_sent_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campaign_contacts
    ADD CONSTRAINT campaign_contacts_sent_integration_id_fkey FOREIGN KEY (sent_integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: campaign_contacts campaign_contacts_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.campaign_contacts
    ADD CONSTRAINT campaign_contacts_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: cashback_balances cashback_balances_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_balances
    ADD CONSTRAINT cashback_balances_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: cashback_configs cashback_configs_email_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_configs
    ADD CONSTRAINT cashback_configs_email_integration_id_fkey FOREIGN KEY (email_integration_id) REFERENCES public.email_integrations(id) ON DELETE SET NULL;


--
-- Name: cashback_configs cashback_configs_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_configs
    ADD CONSTRAINT cashback_configs_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: cashback_configs cashback_configs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_configs
    ADD CONSTRAINT cashback_configs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: cashback_configs cashback_configs_whatsapp_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_configs
    ADD CONSTRAINT cashback_configs_whatsapp_integration_id_fkey FOREIGN KEY (whatsapp_integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: cashback_credits cashback_credits_config_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_credits
    ADD CONSTRAINT cashback_credits_config_id_fkey FOREIGN KEY (config_id) REFERENCES public.cashback_configs(id) ON DELETE SET NULL;


--
-- Name: cashback_credits cashback_credits_coupon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_credits
    ADD CONSTRAINT cashback_credits_coupon_id_fkey FOREIGN KEY (coupon_id) REFERENCES public.generated_coupons(id) ON DELETE SET NULL;


--
-- Name: cashback_credits cashback_credits_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_credits
    ADD CONSTRAINT cashback_credits_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: cashback_exclusions cashback_exclusions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_exclusions
    ADD CONSTRAINT cashback_exclusions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: cashback_executions cashback_executions_config_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_executions
    ADD CONSTRAINT cashback_executions_config_id_fkey FOREIGN KEY (config_id) REFERENCES public.cashback_configs(id) ON DELETE SET NULL;


--
-- Name: cashback_executions cashback_executions_coupon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_executions
    ADD CONSTRAINT cashback_executions_coupon_id_fkey FOREIGN KEY (coupon_id) REFERENCES public.generated_coupons(id) ON DELETE SET NULL;


--
-- Name: cashback_executions cashback_executions_reminder_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_executions
    ADD CONSTRAINT cashback_executions_reminder_id_fkey FOREIGN KEY (reminder_id) REFERENCES public.cashback_reminders(id) ON DELETE SET NULL;


--
-- Name: cashback_executions cashback_executions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_executions
    ADD CONSTRAINT cashback_executions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: cashback_reminders cashback_reminders_config_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_reminders
    ADD CONSTRAINT cashback_reminders_config_id_fkey FOREIGN KEY (config_id) REFERENCES public.cashback_configs(id) ON DELETE SET NULL;


--
-- Name: cashback_reminders cashback_reminders_coupon_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_reminders
    ADD CONSTRAINT cashback_reminders_coupon_id_fkey FOREIGN KEY (coupon_id) REFERENCES public.generated_coupons(id) ON DELETE CASCADE;


--
-- Name: cashback_reminders cashback_reminders_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.cashback_reminders
    ADD CONSTRAINT cashback_reminders_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: chatbot_flow_edges chatbot_flow_edges_flow_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flow_edges
    ADD CONSTRAINT chatbot_flow_edges_flow_id_fkey FOREIGN KEY (flow_id) REFERENCES public.chatbot_flows(id) ON DELETE CASCADE;


--
-- Name: chatbot_flow_edges chatbot_flow_edges_source_node_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flow_edges
    ADD CONSTRAINT chatbot_flow_edges_source_node_id_fkey FOREIGN KEY (source_node_id) REFERENCES public.chatbot_flow_nodes(id) ON DELETE CASCADE;


--
-- Name: chatbot_flow_edges chatbot_flow_edges_target_node_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flow_edges
    ADD CONSTRAINT chatbot_flow_edges_target_node_id_fkey FOREIGN KEY (target_node_id) REFERENCES public.chatbot_flow_nodes(id) ON DELETE CASCADE;


--
-- Name: chatbot_flow_edges chatbot_flow_edges_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flow_edges
    ADD CONSTRAINT chatbot_flow_edges_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: chatbot_flow_nodes chatbot_flow_nodes_flow_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flow_nodes
    ADD CONSTRAINT chatbot_flow_nodes_flow_id_fkey FOREIGN KEY (flow_id) REFERENCES public.chatbot_flows(id) ON DELETE CASCADE;


--
-- Name: chatbot_flow_nodes chatbot_flow_nodes_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flow_nodes
    ADD CONSTRAINT chatbot_flow_nodes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: chatbot_flow_sessions chatbot_flow_sessions_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flow_sessions
    ADD CONSTRAINT chatbot_flow_sessions_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE CASCADE;


--
-- Name: chatbot_flow_sessions chatbot_flow_sessions_flow_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flow_sessions
    ADD CONSTRAINT chatbot_flow_sessions_flow_id_fkey FOREIGN KEY (flow_id) REFERENCES public.chatbot_flows(id) ON DELETE CASCADE;


--
-- Name: chatbot_flows chatbot_flows_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chatbot_flows
    ADD CONSTRAINT chatbot_flows_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: churn_campaign_configs churn_campaign_configs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.churn_campaign_configs
    ADD CONSTRAINT churn_campaign_configs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: churn_campaign_configs churn_campaign_configs_whatsapp_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.churn_campaign_configs
    ADD CONSTRAINT churn_campaign_configs_whatsapp_integration_id_fkey FOREIGN KEY (whatsapp_integration_id) REFERENCES public.integrations(id);


--
-- Name: churn_campaign_triggers churn_campaign_triggers_config_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.churn_campaign_triggers
    ADD CONSTRAINT churn_campaign_triggers_config_id_fkey FOREIGN KEY (config_id) REFERENCES public.churn_campaign_configs(id) ON DELETE CASCADE;


--
-- Name: circuit_breaker_state circuit_breaker_state_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.circuit_breaker_state
    ADD CONSTRAINT circuit_breaker_state_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: contact_blocks contact_blocks_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_blocks
    ADD CONSTRAINT contact_blocks_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE SET NULL;


--
-- Name: contact_blocks contact_blocks_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_blocks
    ADD CONSTRAINT contact_blocks_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: contact_custom_field_values contact_custom_field_values_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_custom_field_values
    ADD CONSTRAINT contact_custom_field_values_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: contact_custom_field_values contact_custom_field_values_field_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_custom_field_values
    ADD CONSTRAINT contact_custom_field_values_field_id_fkey FOREIGN KEY (field_id) REFERENCES public.contact_custom_fields(id) ON DELETE CASCADE;


--
-- Name: contact_custom_field_values contact_custom_field_values_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_custom_field_values
    ADD CONSTRAINT contact_custom_field_values_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: contact_custom_fields contact_custom_fields_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_custom_fields
    ADD CONSTRAINT contact_custom_fields_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: contact_merges contact_merges_merged_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_merges
    ADD CONSTRAINT contact_merges_merged_contact_id_fkey FOREIGN KEY (merged_contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: contact_merges contact_merges_primary_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_merges
    ADD CONSTRAINT contact_merges_primary_contact_id_fkey FOREIGN KEY (primary_contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: contact_merges contact_merges_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_merges
    ADD CONSTRAINT contact_merges_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: contact_policies contact_policies_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contact_policies
    ADD CONSTRAINT contact_policies_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: contacts contacts_li_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.contacts
    ADD CONSTRAINT contacts_li_customer_id_fkey FOREIGN KEY (li_customer_id) REFERENCES public.li_customers(id) ON DELETE SET NULL;


--
-- Name: conversation_events conversation_events_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversation_events
    ADD CONSTRAINT conversation_events_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE CASCADE;


--
-- Name: conversation_events conversation_events_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversation_events
    ADD CONSTRAINT conversation_events_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: conversation_tags conversation_tags_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversation_tags
    ADD CONSTRAINT conversation_tags_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE CASCADE;


--
-- Name: conversation_tags conversation_tags_tag_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversation_tags
    ADD CONSTRAINT conversation_tags_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES public.tags(id) ON DELETE CASCADE;


--
-- Name: conversations conversations_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.whatsapp_channels(id) ON DELETE SET NULL;


--
-- Name: conversations conversations_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE CASCADE;


--
-- Name: conversations conversations_current_ai_agent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_current_ai_agent_id_fkey FOREIGN KEY (current_ai_agent_id) REFERENCES public.ai_agents(id);


--
-- Name: conversations conversations_inbox_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_inbox_id_fkey FOREIGN KEY (inbox_id) REFERENCES public.inboxes(id) ON DELETE SET NULL;


--
-- Name: conversations conversations_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: conversations conversations_kanban_column_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.conversations
    ADD CONSTRAINT conversations_kanban_column_id_fkey FOREIGN KEY (kanban_column_id) REFERENCES public.kanban_columns(id) ON DELETE SET NULL;


--
-- Name: crm_segments crm_segments_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.crm_segments
    ADD CONSTRAINT crm_segments_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: customer_rfm_category_snapshots customer_rfm_category_snapshots_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_rfm_category_snapshots
    ADD CONSTRAINT customer_rfm_category_snapshots_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: customer_rfm_category_snapshots customer_rfm_category_snapshots_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_rfm_category_snapshots
    ADD CONSTRAINT customer_rfm_category_snapshots_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: customer_rfm_profit customer_rfm_profit_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_rfm_profit
    ADD CONSTRAINT customer_rfm_profit_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: customer_rfm_snapshots customer_rfm_snapshots_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_rfm_snapshots
    ADD CONSTRAINT customer_rfm_snapshots_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: customer_rfm_snapshots customer_rfm_snapshots_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_rfm_snapshots
    ADD CONSTRAINT customer_rfm_snapshots_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: customer_tags customer_tags_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_tags
    ADD CONSTRAINT customer_tags_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.li_customers(id) ON DELETE CASCADE;


--
-- Name: customer_tags customer_tags_tag_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_tags
    ADD CONSTRAINT customer_tags_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES public.tags(id) ON DELETE CASCADE;


--
-- Name: customer_tags customer_tags_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_tags
    ADD CONSTRAINT customer_tags_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: customer_touches customer_touches_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.customer_touches
    ADD CONSTRAINT customer_touches_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: dead_letter_queue dead_letter_queue_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.dead_letter_queue
    ADD CONSTRAINT dead_letter_queue_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: domain_event_deliveries domain_event_deliveries_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.domain_event_deliveries
    ADD CONSTRAINT domain_event_deliveries_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.domain_events(id) ON DELETE CASCADE;


--
-- Name: domain_events domain_events_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.domain_events
    ADD CONSTRAINT domain_events_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: email_campaign_conversions email_campaign_conversions_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_conversions
    ADD CONSTRAINT email_campaign_conversions_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.email_campaigns(id) ON DELETE CASCADE;


--
-- Name: email_campaign_conversions email_campaign_conversions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_conversions
    ADD CONSTRAINT email_campaign_conversions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: email_campaign_coupons email_campaign_coupons_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_coupons
    ADD CONSTRAINT email_campaign_coupons_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.email_campaigns(id) ON DELETE CASCADE;


--
-- Name: email_campaign_coupons email_campaign_coupons_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_coupons
    ADD CONSTRAINT email_campaign_coupons_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: email_campaign_logs email_campaign_logs_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_logs
    ADD CONSTRAINT email_campaign_logs_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.email_campaigns(id) ON DELETE CASCADE;


--
-- Name: email_campaign_logs email_campaign_logs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaign_logs
    ADD CONSTRAINT email_campaign_logs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: email_campaigns email_campaigns_email_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaigns
    ADD CONSTRAINT email_campaigns_email_integration_id_fkey FOREIGN KEY (email_integration_id) REFERENCES public.email_integrations(id);


--
-- Name: email_campaigns email_campaigns_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaigns
    ADD CONSTRAINT email_campaigns_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.email_templates(id) ON DELETE SET NULL;


--
-- Name: email_campaigns email_campaigns_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_campaigns
    ADD CONSTRAINT email_campaigns_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: email_events email_events_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_events
    ADD CONSTRAINT email_events_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.email_campaigns(id) ON DELETE CASCADE;


--
-- Name: email_events email_events_log_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_events
    ADD CONSTRAINT email_events_log_id_fkey FOREIGN KEY (log_id) REFERENCES public.email_campaign_logs(id) ON DELETE SET NULL;


--
-- Name: email_events email_events_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_events
    ADD CONSTRAINT email_events_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: email_integration_senders email_integration_senders_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_integration_senders
    ADD CONSTRAINT email_integration_senders_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.email_integrations(id) ON DELETE CASCADE;


--
-- Name: email_integration_senders email_integration_senders_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_integration_senders
    ADD CONSTRAINT email_integration_senders_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: email_integrations email_integrations_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_integrations
    ADD CONSTRAINT email_integrations_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: email_send_queue email_send_queue_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_send_queue
    ADD CONSTRAINT email_send_queue_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.email_campaigns(id) ON DELETE CASCADE;


--
-- Name: email_send_queue email_send_queue_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_send_queue
    ADD CONSTRAINT email_send_queue_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: email_suppression_list email_suppression_list_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_suppression_list
    ADD CONSTRAINT email_suppression_list_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.email_campaigns(id) ON DELETE SET NULL;


--
-- Name: email_suppression_list email_suppression_list_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_suppression_list
    ADD CONSTRAINT email_suppression_list_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: email_templates email_templates_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_templates
    ADD CONSTRAINT email_templates_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: email_unsubscribe_tokens email_unsubscribe_tokens_campaign_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_unsubscribe_tokens
    ADD CONSTRAINT email_unsubscribe_tokens_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES public.email_campaigns(id) ON DELETE CASCADE;


--
-- Name: email_unsubscribe_tokens email_unsubscribe_tokens_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.email_unsubscribe_tokens
    ADD CONSTRAINT email_unsubscribe_tokens_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: function_metrics function_metrics_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.function_metrics
    ADD CONSTRAINT function_metrics_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: ga4_order_sources ga4_order_sources_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.ga4_order_sources
    ADD CONSTRAINT ga4_order_sources_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: generated_coupons generated_coupons_config_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generated_coupons
    ADD CONSTRAINT generated_coupons_config_id_fkey FOREIGN KEY (config_id) REFERENCES public.cashback_configs(id) ON DELETE CASCADE;


--
-- Name: generated_coupons generated_coupons_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generated_coupons
    ADD CONSTRAINT generated_coupons_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: generated_coupons generated_coupons_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.generated_coupons
    ADD CONSTRAINT generated_coupons_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_account_budget google_ads_account_budget_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_account_budget
    ADD CONSTRAINT google_ads_account_budget_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_account_budget google_ads_account_budget_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_account_budget
    ADD CONSTRAINT google_ads_account_budget_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_accounts google_ads_accounts_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_accounts
    ADD CONSTRAINT google_ads_accounts_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_action_outcomes google_ads_action_outcomes_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_action_outcomes
    ADD CONSTRAINT google_ads_action_outcomes_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_action_outcomes google_ads_action_outcomes_audit_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_action_outcomes
    ADD CONSTRAINT google_ads_action_outcomes_audit_id_fkey FOREIGN KEY (audit_id) REFERENCES public.google_ads_audit_log(id) ON DELETE CASCADE;


--
-- Name: google_ads_action_outcomes google_ads_action_outcomes_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_action_outcomes
    ADD CONSTRAINT google_ads_action_outcomes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_ad_groups google_ads_ad_groups_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_ad_groups
    ADD CONSTRAINT google_ads_ad_groups_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_ad_groups google_ads_ad_groups_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_ad_groups
    ADD CONSTRAINT google_ads_ad_groups_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_ads google_ads_ads_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_ads
    ADD CONSTRAINT google_ads_ads_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_ads google_ads_ads_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_ads
    ADD CONSTRAINT google_ads_ads_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_asset_group_assets google_ads_asset_group_assets_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_asset_group_assets
    ADD CONSTRAINT google_ads_asset_group_assets_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_asset_group_assets google_ads_asset_group_assets_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_asset_group_assets
    ADD CONSTRAINT google_ads_asset_group_assets_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_asset_groups google_ads_asset_groups_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_asset_groups
    ADD CONSTRAINT google_ads_asset_groups_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_asset_groups google_ads_asset_groups_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_asset_groups
    ADD CONSTRAINT google_ads_asset_groups_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_audit_log google_ads_audit_log_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_audit_log
    ADD CONSTRAINT google_ads_audit_log_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE SET NULL;


--
-- Name: google_ads_audit_log google_ads_audit_log_recommendation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_audit_log
    ADD CONSTRAINT google_ads_audit_log_recommendation_id_fkey FOREIGN KEY (recommendation_id) REFERENCES public.google_ads_recommendations(id) ON DELETE SET NULL;


--
-- Name: google_ads_audit_log google_ads_audit_log_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_audit_log
    ADD CONSTRAINT google_ads_audit_log_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_bidding_strategies google_ads_bidding_strategies_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_bidding_strategies
    ADD CONSTRAINT google_ads_bidding_strategies_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_bidding_strategies google_ads_bidding_strategies_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_bidding_strategies
    ADD CONSTRAINT google_ads_bidding_strategies_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_campaign_conversions google_ads_campaign_conversions_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaign_conversions
    ADD CONSTRAINT google_ads_campaign_conversions_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_campaign_conversions google_ads_campaign_conversions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaign_conversions
    ADD CONSTRAINT google_ads_campaign_conversions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_campaign_daily google_ads_campaign_daily_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaign_daily
    ADD CONSTRAINT google_ads_campaign_daily_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_campaign_daily google_ads_campaign_daily_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaign_daily
    ADD CONSTRAINT google_ads_campaign_daily_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_campaign_targets google_ads_campaign_targets_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaign_targets
    ADD CONSTRAINT google_ads_campaign_targets_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_campaign_targets google_ads_campaign_targets_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaign_targets
    ADD CONSTRAINT google_ads_campaign_targets_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_campaigns google_ads_campaigns_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaigns
    ADD CONSTRAINT google_ads_campaigns_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_campaigns google_ads_campaigns_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_campaigns
    ADD CONSTRAINT google_ads_campaigns_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_changes google_ads_changes_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_changes
    ADD CONSTRAINT google_ads_changes_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_changes google_ads_changes_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_changes
    ADD CONSTRAINT google_ads_changes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_conversion_actions google_ads_conversion_actions_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_conversion_actions
    ADD CONSTRAINT google_ads_conversion_actions_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_conversion_actions google_ads_conversion_actions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_conversion_actions
    ADD CONSTRAINT google_ads_conversion_actions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_conversion_goals google_ads_conversion_goals_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_conversion_goals
    ADD CONSTRAINT google_ads_conversion_goals_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_conversion_goals google_ads_conversion_goals_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_conversion_goals
    ADD CONSTRAINT google_ads_conversion_goals_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_conversion_monthly google_ads_conversion_monthly_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_conversion_monthly
    ADD CONSTRAINT google_ads_conversion_monthly_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_conversion_monthly google_ads_conversion_monthly_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_conversion_monthly
    ADD CONSTRAINT google_ads_conversion_monthly_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_demographics google_ads_demographics_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_demographics
    ADD CONSTRAINT google_ads_demographics_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_demographics google_ads_demographics_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_demographics
    ADD CONSTRAINT google_ads_demographics_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_device_monthly google_ads_device_monthly_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_device_monthly
    ADD CONSTRAINT google_ads_device_monthly_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_device_monthly google_ads_device_monthly_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_device_monthly
    ADD CONSTRAINT google_ads_device_monthly_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_geo_stats google_ads_geo_stats_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_geo_stats
    ADD CONSTRAINT google_ads_geo_stats_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_geo_stats google_ads_geo_stats_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_geo_stats
    ADD CONSTRAINT google_ads_geo_stats_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_google_recommendations google_ads_google_recommendations_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_google_recommendations
    ADD CONSTRAINT google_ads_google_recommendations_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_google_recommendations google_ads_google_recommendations_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_google_recommendations
    ADD CONSTRAINT google_ads_google_recommendations_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_hour_stats google_ads_hour_stats_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_hour_stats
    ADD CONSTRAINT google_ads_hour_stats_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_hour_stats google_ads_hour_stats_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_hour_stats
    ADD CONSTRAINT google_ads_hour_stats_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_impression_share google_ads_impression_share_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_impression_share
    ADD CONSTRAINT google_ads_impression_share_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_impression_share google_ads_impression_share_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_impression_share
    ADD CONSTRAINT google_ads_impression_share_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_keywords google_ads_keywords_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_keywords
    ADD CONSTRAINT google_ads_keywords_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_keywords google_ads_keywords_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_keywords
    ADD CONSTRAINT google_ads_keywords_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_landing_pages google_ads_landing_pages_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_landing_pages
    ADD CONSTRAINT google_ads_landing_pages_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_landing_pages google_ads_landing_pages_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_landing_pages
    ADD CONSTRAINT google_ads_landing_pages_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_negatives google_ads_negatives_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_negatives
    ADD CONSTRAINT google_ads_negatives_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_negatives google_ads_negatives_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_negatives
    ADD CONSTRAINT google_ads_negatives_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_offline_conversions google_ads_offline_conversions_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_offline_conversions
    ADD CONSTRAINT google_ads_offline_conversions_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_offline_conversions google_ads_offline_conversions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_offline_conversions
    ADD CONSTRAINT google_ads_offline_conversions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_products google_ads_products_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_products
    ADD CONSTRAINT google_ads_products_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_products google_ads_products_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_products
    ADD CONSTRAINT google_ads_products_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_recommendations google_ads_recommendations_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_recommendations
    ADD CONSTRAINT google_ads_recommendations_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_recommendations google_ads_recommendations_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_recommendations
    ADD CONSTRAINT google_ads_recommendations_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_search_terms google_ads_search_terms_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_search_terms
    ADD CONSTRAINT google_ads_search_terms_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_search_terms google_ads_search_terms_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_search_terms
    ADD CONSTRAINT google_ads_search_terms_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_unit_economics google_ads_unit_economics_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_unit_economics
    ADD CONSTRAINT google_ads_unit_economics_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_unit_economics google_ads_unit_economics_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_unit_economics
    ADD CONSTRAINT google_ads_unit_economics_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: google_ads_user_lists google_ads_user_lists_account_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_user_lists
    ADD CONSTRAINT google_ads_user_lists_account_id_fkey FOREIGN KEY (account_id) REFERENCES public.google_ads_accounts(id) ON DELETE CASCADE;


--
-- Name: google_ads_user_lists google_ads_user_lists_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.google_ads_user_lists
    ADD CONSTRAINT google_ads_user_lists_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: inbox_routing_rules inbox_routing_rules_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inbox_routing_rules
    ADD CONSTRAINT inbox_routing_rules_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: inboxes inboxes_ai_agent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inboxes
    ADD CONSTRAINT inboxes_ai_agent_id_fkey FOREIGN KEY (ai_agent_id) REFERENCES public.ai_agents(id) ON DELETE SET NULL;


--
-- Name: inboxes inboxes_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inboxes
    ADD CONSTRAINT inboxes_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.whatsapp_channels(id) ON DELETE CASCADE;


--
-- Name: inboxes inboxes_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inboxes
    ADD CONSTRAINT inboxes_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: inboxes inboxes_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.inboxes
    ADD CONSTRAINT inboxes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_ad_welcome_flows instagram_ad_welcome_flows_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_ad_welcome_flows
    ADD CONSTRAINT instagram_ad_welcome_flows_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_ai_flow_drafts instagram_ai_flow_drafts_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_ai_flow_drafts
    ADD CONSTRAINT instagram_ai_flow_drafts_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_blocked_users instagram_blocked_users_blocked_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_blocked_users
    ADD CONSTRAINT instagram_blocked_users_blocked_by_fkey FOREIGN KEY (blocked_by) REFERENCES auth.users(id);


--
-- Name: instagram_blocked_users instagram_blocked_users_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_blocked_users
    ADD CONSTRAINT instagram_blocked_users_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_channel_capabilities instagram_channel_capabilities_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_channel_capabilities
    ADD CONSTRAINT instagram_channel_capabilities_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE CASCADE;


--
-- Name: instagram_channel_capabilities instagram_channel_capabilities_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_channel_capabilities
    ADD CONSTRAINT instagram_channel_capabilities_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_channel_insights instagram_channel_insights_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_channel_insights
    ADD CONSTRAINT instagram_channel_insights_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_channels instagram_channels_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_channels
    ADD CONSTRAINT instagram_channels_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_comment_queue instagram_comment_queue_moderated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_comment_queue
    ADD CONSTRAINT instagram_comment_queue_moderated_by_fkey FOREIGN KEY (moderated_by) REFERENCES auth.users(id);


--
-- Name: instagram_comment_queue instagram_comment_queue_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_comment_queue
    ADD CONSTRAINT instagram_comment_queue_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_comment_replies_log instagram_comment_replies_log_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_comment_replies_log
    ADD CONSTRAINT instagram_comment_replies_log_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_contact_pauses instagram_contact_pauses_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_contact_pauses
    ADD CONSTRAINT instagram_contact_pauses_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE CASCADE;


--
-- Name: instagram_contact_pauses instagram_contact_pauses_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_contact_pauses
    ADD CONSTRAINT instagram_contact_pauses_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.instagram_contacts(id) ON DELETE CASCADE;


--
-- Name: instagram_contact_pauses instagram_contact_pauses_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_contact_pauses
    ADD CONSTRAINT instagram_contact_pauses_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_contact_tags instagram_contact_tags_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_contact_tags
    ADD CONSTRAINT instagram_contact_tags_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.instagram_contacts(id) ON DELETE CASCADE;


--
-- Name: instagram_contact_tags instagram_contact_tags_tag_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_contact_tags
    ADD CONSTRAINT instagram_contact_tags_tag_id_fkey FOREIGN KEY (tag_id) REFERENCES public.instagram_tags(id) ON DELETE CASCADE;


--
-- Name: instagram_contact_tags instagram_contact_tags_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_contact_tags
    ADD CONSTRAINT instagram_contact_tags_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_contacts instagram_contacts_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_contacts
    ADD CONSTRAINT instagram_contacts_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE CASCADE;


--
-- Name: instagram_contacts instagram_contacts_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_contacts
    ADD CONSTRAINT instagram_contacts_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_content instagram_content_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_content
    ADD CONSTRAINT instagram_content_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE CASCADE;


--
-- Name: instagram_content instagram_content_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_content
    ADD CONSTRAINT instagram_content_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id);


--
-- Name: instagram_content instagram_content_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_content
    ADD CONSTRAINT instagram_content_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_cta_link_clicks instagram_cta_link_clicks_cta_link_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_cta_link_clicks
    ADD CONSTRAINT instagram_cta_link_clicks_cta_link_id_fkey FOREIGN KEY (cta_link_id) REFERENCES public.instagram_cta_links(id) ON DELETE CASCADE;


--
-- Name: instagram_cta_link_clicks instagram_cta_link_clicks_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_cta_link_clicks
    ADD CONSTRAINT instagram_cta_link_clicks_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_cta_links instagram_cta_links_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_cta_links
    ADD CONSTRAINT instagram_cta_links_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_data_collection_events instagram_data_collection_events_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_data_collection_events
    ADD CONSTRAINT instagram_data_collection_events_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_deep_links instagram_deep_links_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_deep_links
    ADD CONSTRAINT instagram_deep_links_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_event_log instagram_event_log_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_event_log
    ADD CONSTRAINT instagram_event_log_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE SET NULL;


--
-- Name: instagram_event_log instagram_event_log_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_event_log
    ADD CONSTRAINT instagram_event_log_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.instagram_contacts(id) ON DELETE SET NULL;


--
-- Name: instagram_event_log instagram_event_log_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_event_log
    ADD CONSTRAINT instagram_event_log_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_event_log instagram_event_log_thread_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_event_log
    ADD CONSTRAINT instagram_event_log_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES public.instagram_threads(id) ON DELETE SET NULL;


--
-- Name: instagram_experimental_executions instagram_experimental_executions_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_experimental_executions
    ADD CONSTRAINT instagram_experimental_executions_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE CASCADE;


--
-- Name: instagram_experimental_executions instagram_experimental_executions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_experimental_executions
    ADD CONSTRAINT instagram_experimental_executions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_feature_flags instagram_feature_flags_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_feature_flags
    ADD CONSTRAINT instagram_feature_flags_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE CASCADE;


--
-- Name: instagram_feature_flags instagram_feature_flags_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_feature_flags
    ADD CONSTRAINT instagram_feature_flags_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_flow_edges instagram_flow_edges_source_node_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_edges
    ADD CONSTRAINT instagram_flow_edges_source_node_id_fkey FOREIGN KEY (source_node_id) REFERENCES public.instagram_flow_nodes(id) ON DELETE CASCADE;


--
-- Name: instagram_flow_edges instagram_flow_edges_target_node_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_edges
    ADD CONSTRAINT instagram_flow_edges_target_node_id_fkey FOREIGN KEY (target_node_id) REFERENCES public.instagram_flow_nodes(id) ON DELETE CASCADE;


--
-- Name: instagram_flow_edges instagram_flow_edges_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_edges
    ADD CONSTRAINT instagram_flow_edges_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_flow_edges instagram_flow_edges_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_edges
    ADD CONSTRAINT instagram_flow_edges_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.instagram_flow_versions(id) ON DELETE CASCADE;


--
-- Name: instagram_flow_nodes instagram_flow_nodes_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_nodes
    ADD CONSTRAINT instagram_flow_nodes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_flow_nodes instagram_flow_nodes_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_nodes
    ADD CONSTRAINT instagram_flow_nodes_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.instagram_flow_versions(id) ON DELETE CASCADE;


--
-- Name: instagram_flow_run_steps instagram_flow_run_steps_run_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_run_steps
    ADD CONSTRAINT instagram_flow_run_steps_run_id_fkey FOREIGN KEY (run_id) REFERENCES public.instagram_flow_runs(id) ON DELETE CASCADE;


--
-- Name: instagram_flow_run_steps instagram_flow_run_steps_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_run_steps
    ADD CONSTRAINT instagram_flow_run_steps_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_flow_runs instagram_flow_runs_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_runs
    ADD CONSTRAINT instagram_flow_runs_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.instagram_contacts(id);


--
-- Name: instagram_flow_runs instagram_flow_runs_flow_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_runs
    ADD CONSTRAINT instagram_flow_runs_flow_id_fkey FOREIGN KEY (flow_id) REFERENCES public.instagram_flows(id);


--
-- Name: instagram_flow_runs instagram_flow_runs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_runs
    ADD CONSTRAINT instagram_flow_runs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_flow_runs instagram_flow_runs_thread_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_runs
    ADD CONSTRAINT instagram_flow_runs_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES public.instagram_threads(id);


--
-- Name: instagram_flow_runs instagram_flow_runs_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_runs
    ADD CONSTRAINT instagram_flow_runs_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.instagram_flow_versions(id);


--
-- Name: instagram_flow_versions instagram_flow_versions_flow_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_versions
    ADD CONSTRAINT instagram_flow_versions_flow_id_fkey FOREIGN KEY (flow_id) REFERENCES public.instagram_flows(id) ON DELETE CASCADE;


--
-- Name: instagram_flow_versions instagram_flow_versions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flow_versions
    ADD CONSTRAINT instagram_flow_versions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_flows instagram_flows_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flows
    ADD CONSTRAINT instagram_flows_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE CASCADE;


--
-- Name: instagram_flows instagram_flows_live_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flows
    ADD CONSTRAINT instagram_flows_live_version_id_fkey FOREIGN KEY (live_version_id) REFERENCES public.instagram_flow_versions(id);


--
-- Name: instagram_flows instagram_flows_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_flows
    ADD CONSTRAINT instagram_flows_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_follow_dm_configs instagram_follow_dm_configs_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_follow_dm_configs
    ADD CONSTRAINT instagram_follow_dm_configs_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE CASCADE;


--
-- Name: instagram_follow_dm_configs instagram_follow_dm_configs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_follow_dm_configs
    ADD CONSTRAINT instagram_follow_dm_configs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_ice_breakers instagram_ice_breakers_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_ice_breakers
    ADD CONSTRAINT instagram_ice_breakers_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_media_insights instagram_media_insights_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_media_insights
    ADD CONSTRAINT instagram_media_insights_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_media_watchlist instagram_media_watchlist_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_media_watchlist
    ADD CONSTRAINT instagram_media_watchlist_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_messages instagram_messages_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_messages
    ADD CONSTRAINT instagram_messages_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_messages instagram_messages_thread_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_messages
    ADD CONSTRAINT instagram_messages_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES public.instagram_threads(id) ON DELETE CASCADE;


--
-- Name: instagram_metrics_daily instagram_metrics_daily_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_metrics_daily
    ADD CONSTRAINT instagram_metrics_daily_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_outbox instagram_outbox_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_outbox
    ADD CONSTRAINT instagram_outbox_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE CASCADE;


--
-- Name: instagram_outbox instagram_outbox_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_outbox
    ADD CONSTRAINT instagram_outbox_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.instagram_contacts(id) ON DELETE SET NULL;


--
-- Name: instagram_outbox instagram_outbox_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_outbox
    ADD CONSTRAINT instagram_outbox_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_outbox instagram_outbox_thread_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_outbox
    ADD CONSTRAINT instagram_outbox_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES public.instagram_threads(id) ON DELETE SET NULL;


--
-- Name: instagram_persistent_menu_items instagram_persistent_menu_items_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_persistent_menu_items
    ADD CONSTRAINT instagram_persistent_menu_items_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_quick_automation_installs instagram_quick_automation_installs_template_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_quick_automation_installs
    ADD CONSTRAINT instagram_quick_automation_installs_template_id_fkey FOREIGN KEY (template_id) REFERENCES public.instagram_quick_automation_templates(id);


--
-- Name: instagram_quick_automation_installs instagram_quick_automation_installs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_quick_automation_installs
    ADD CONSTRAINT instagram_quick_automation_installs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_share_dm_configs instagram_share_dm_configs_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_share_dm_configs
    ADD CONSTRAINT instagram_share_dm_configs_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE CASCADE;


--
-- Name: instagram_share_dm_configs instagram_share_dm_configs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_share_dm_configs
    ADD CONSTRAINT instagram_share_dm_configs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_tags instagram_tags_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_tags
    ADD CONSTRAINT instagram_tags_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE CASCADE;


--
-- Name: instagram_tags instagram_tags_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_tags
    ADD CONSTRAINT instagram_tags_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_term_blacklist instagram_term_blacklist_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_term_blacklist
    ADD CONSTRAINT instagram_term_blacklist_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_threads instagram_threads_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_threads
    ADD CONSTRAINT instagram_threads_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE CASCADE;


--
-- Name: instagram_threads instagram_threads_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_threads
    ADD CONSTRAINT instagram_threads_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.instagram_contacts(id) ON DELETE CASCADE;


--
-- Name: instagram_threads instagram_threads_spam_marked_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_threads
    ADD CONSTRAINT instagram_threads_spam_marked_by_fkey FOREIGN KEY (spam_marked_by) REFERENCES auth.users(id);


--
-- Name: instagram_threads instagram_threads_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_threads
    ADD CONSTRAINT instagram_threads_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_trigger_rules instagram_trigger_rules_flow_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_trigger_rules
    ADD CONSTRAINT instagram_trigger_rules_flow_id_fkey FOREIGN KEY (flow_id) REFERENCES public.instagram_flows(id) ON DELETE CASCADE;


--
-- Name: instagram_trigger_rules instagram_trigger_rules_instagram_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_trigger_rules
    ADD CONSTRAINT instagram_trigger_rules_instagram_integration_id_fkey FOREIGN KEY (instagram_integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: instagram_trigger_rules instagram_trigger_rules_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_trigger_rules
    ADD CONSTRAINT instagram_trigger_rules_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: instagram_webhook_deliveries instagram_webhook_deliveries_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.instagram_webhook_deliveries
    ADD CONSTRAINT instagram_webhook_deliveries_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.instagram_channels(id) ON DELETE SET NULL;


--
-- Name: integrations integrations_store_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integrations
    ADD CONSTRAINT integrations_store_integration_id_fkey FOREIGN KEY (store_integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: integrations integrations_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.integrations
    ADD CONSTRAINT integrations_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: leads leads_contact_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_contact_id_fkey FOREIGN KEY (contact_id) REFERENCES public.contacts(id) ON DELETE SET NULL;


--
-- Name: leads leads_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE SET NULL;


--
-- Name: leads leads_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: leads leads_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.leads
    ADD CONSTRAINT leads_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_abandonment_campaigns li_abandonment_campaigns_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_abandonment_campaigns
    ADD CONSTRAINT li_abandonment_campaigns_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: li_abandonment_campaigns li_abandonment_campaigns_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_abandonment_campaigns
    ADD CONSTRAINT li_abandonment_campaigns_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_customers li_customers_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_customers
    ADD CONSTRAINT li_customers_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: li_customers li_customers_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_customers
    ADD CONSTRAINT li_customers_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_grade_variations li_grade_variations_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_grade_variations
    ADD CONSTRAINT li_grade_variations_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: li_group_job_items li_group_job_items_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_group_job_items
    ADD CONSTRAINT li_group_job_items_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.li_group_jobs(id) ON DELETE CASCADE;


--
-- Name: li_group_job_items li_group_job_items_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_group_job_items
    ADD CONSTRAINT li_group_job_items_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_group_jobs li_group_jobs_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_group_jobs
    ADD CONSTRAINT li_group_jobs_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: li_group_jobs li_group_jobs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_group_jobs
    ADD CONSTRAINT li_group_jobs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_group_jobs li_group_jobs_undo_of_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_group_jobs
    ADD CONSTRAINT li_group_jobs_undo_of_fkey FOREIGN KEY (undo_of) REFERENCES public.li_group_jobs(id) ON DELETE SET NULL;


--
-- Name: li_marketing_outbox li_marketing_outbox_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_marketing_outbox
    ADD CONSTRAINT li_marketing_outbox_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: li_marketing_outbox li_marketing_outbox_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_marketing_outbox
    ADD CONSTRAINT li_marketing_outbox_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_marketing_settings li_marketing_settings_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_marketing_settings
    ADD CONSTRAINT li_marketing_settings_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_native_toggle_log li_native_toggle_log_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_native_toggle_log
    ADD CONSTRAINT li_native_toggle_log_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_newsletter_scan_state li_newsletter_scan_state_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_newsletter_scan_state
    ADD CONSTRAINT li_newsletter_scan_state_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: li_newsletter_scan_state li_newsletter_scan_state_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_newsletter_scan_state
    ADD CONSTRAINT li_newsletter_scan_state_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_newsletter_subscribers li_newsletter_subscribers_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_newsletter_subscribers
    ADD CONSTRAINT li_newsletter_subscribers_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: li_newsletter_subscribers li_newsletter_subscribers_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_newsletter_subscribers
    ADD CONSTRAINT li_newsletter_subscribers_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_order_items li_order_items_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_order_items
    ADD CONSTRAINT li_order_items_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.li_orders(id) ON DELETE CASCADE;


--
-- Name: li_order_items li_order_items_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_order_items
    ADD CONSTRAINT li_order_items_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_orders li_orders_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_orders
    ADD CONSTRAINT li_orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.li_customers(id) ON DELETE SET NULL;


--
-- Name: li_orders li_orders_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_orders
    ADD CONSTRAINT li_orders_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: li_orders li_orders_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_orders
    ADD CONSTRAINT li_orders_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_products li_products_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_products
    ADD CONSTRAINT li_products_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: li_products li_products_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_products
    ADD CONSTRAINT li_products_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_sync_state li_sync_state_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_sync_state
    ADD CONSTRAINT li_sync_state_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: li_sync_state li_sync_state_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_sync_state
    ADD CONSTRAINT li_sync_state_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_waitlist_snapshots li_waitlist_snapshots_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_waitlist_snapshots
    ADD CONSTRAINT li_waitlist_snapshots_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: li_waitlist_snapshots li_waitlist_snapshots_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_waitlist_snapshots
    ADD CONSTRAINT li_waitlist_snapshots_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: li_webhook_events li_webhook_events_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_webhook_events
    ADD CONSTRAINT li_webhook_events_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: li_webhook_events li_webhook_events_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.li_webhook_events
    ADD CONSTRAINT li_webhook_events_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: loyalty_points loyalty_points_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_points
    ADD CONSTRAINT loyalty_points_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: loyalty_programs loyalty_programs_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_programs
    ADD CONSTRAINT loyalty_programs_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: loyalty_programs loyalty_programs_whatsapp_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.loyalty_programs
    ADD CONSTRAINT loyalty_programs_whatsapp_integration_id_fkey FOREIGN KEY (whatsapp_integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: me_auto_sync_configs me_auto_sync_configs_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.me_auto_sync_configs
    ADD CONSTRAINT me_auto_sync_configs_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: me_auto_sync_configs me_auto_sync_configs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.me_auto_sync_configs
    ADD CONSTRAINT me_auto_sync_configs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: me_shipments me_shipments_bling_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.me_shipments
    ADD CONSTRAINT me_shipments_bling_order_id_fkey FOREIGN KEY (bling_order_id) REFERENCES public.bling_orders(id) ON DELETE SET NULL;


--
-- Name: me_shipments me_shipments_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.me_shipments
    ADD CONSTRAINT me_shipments_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: me_shipments me_shipments_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.me_shipments
    ADD CONSTRAINT me_shipments_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: me_sync_jobs me_sync_jobs_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.me_sync_jobs
    ADD CONSTRAINT me_sync_jobs_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id);


--
-- Name: melhor_envio_tokens melhor_envio_tokens_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.melhor_envio_tokens
    ADD CONSTRAINT melhor_envio_tokens_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: member_permissions member_permissions_team_member_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_permissions
    ADD CONSTRAINT member_permissions_team_member_id_fkey FOREIGN KEY (team_member_id) REFERENCES public.team_members(id) ON DELETE CASCADE;


--
-- Name: messages messages_conversation_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.messages
    ADD CONSTRAINT messages_conversation_id_fkey FOREIGN KEY (conversation_id) REFERENCES public.conversations(id) ON DELETE CASCADE;


--
-- Name: notification_settings notification_settings_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_settings
    ADD CONSTRAINT notification_settings_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: nuvemshop_customers nuvemshop_customers_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_customers
    ADD CONSTRAINT nuvemshop_customers_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: nuvemshop_lgpd_events nuvemshop_lgpd_events_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_lgpd_events
    ADD CONSTRAINT nuvemshop_lgpd_events_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: nuvemshop_order_items nuvemshop_order_items_order_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_order_items
    ADD CONSTRAINT nuvemshop_order_items_order_id_fkey FOREIGN KEY (order_id) REFERENCES public.nuvemshop_orders(id) ON DELETE CASCADE;


--
-- Name: nuvemshop_orders nuvemshop_orders_customer_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_orders
    ADD CONSTRAINT nuvemshop_orders_customer_id_fkey FOREIGN KEY (customer_id) REFERENCES public.nuvemshop_customers(id) ON DELETE SET NULL;


--
-- Name: nuvemshop_orders nuvemshop_orders_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_orders
    ADD CONSTRAINT nuvemshop_orders_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: nuvemshop_products nuvemshop_products_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_products
    ADD CONSTRAINT nuvemshop_products_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: nuvemshop_sync_state nuvemshop_sync_state_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_sync_state
    ADD CONSTRAINT nuvemshop_sync_state_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: nuvemshop_webhook_events nuvemshop_webhook_events_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.nuvemshop_webhook_events
    ADD CONSTRAINT nuvemshop_webhook_events_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: order_notification_configs order_notification_configs_email_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_notification_configs
    ADD CONSTRAINT order_notification_configs_email_integration_id_fkey FOREIGN KEY (email_integration_id) REFERENCES public.email_integrations(id) ON DELETE SET NULL;


--
-- Name: order_notification_configs order_notification_configs_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_notification_configs
    ADD CONSTRAINT order_notification_configs_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: order_notification_configs order_notification_configs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_notification_configs
    ADD CONSTRAINT order_notification_configs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: order_notification_configs order_notification_configs_whatsapp_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_notification_configs
    ADD CONSTRAINT order_notification_configs_whatsapp_integration_id_fkey FOREIGN KEY (whatsapp_integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: order_notification_executions order_notification_executions_config_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_notification_executions
    ADD CONSTRAINT order_notification_executions_config_id_fkey FOREIGN KEY (config_id) REFERENCES public.order_notification_configs(id) ON DELETE SET NULL;


--
-- Name: order_notification_executions order_notification_executions_rule_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_notification_executions
    ADD CONSTRAINT order_notification_executions_rule_id_fkey FOREIGN KEY (rule_id) REFERENCES public.order_notification_status_rules(id) ON DELETE SET NULL;


--
-- Name: order_notification_executions order_notification_executions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_notification_executions
    ADD CONSTRAINT order_notification_executions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: order_notification_status_rules order_notification_status_rules_config_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_notification_status_rules
    ADD CONSTRAINT order_notification_status_rules_config_id_fkey FOREIGN KEY (config_id) REFERENCES public.order_notification_configs(id) ON DELETE CASCADE;


--
-- Name: order_notification_status_rules order_notification_status_rules_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.order_notification_status_rules
    ADD CONSTRAINT order_notification_status_rules_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: outbound_queue outbound_queue_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbound_queue
    ADD CONSTRAINT outbound_queue_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.whatsapp_channels(id) ON DELETE CASCADE;


--
-- Name: outbound_queue outbound_queue_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbound_queue
    ADD CONSTRAINT outbound_queue_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.messages(id) ON DELETE SET NULL;


--
-- Name: outbound_queue outbound_queue_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.outbound_queue
    ADD CONSTRAINT outbound_queue_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: presale_pages presale_pages_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.presale_pages
    ADD CONSTRAINT presale_pages_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: presale_pages presale_pages_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.presale_pages
    ADD CONSTRAINT presale_pages_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: presale_signups presale_signups_page_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.presale_signups
    ADD CONSTRAINT presale_signups_page_id_fkey FOREIGN KEY (page_id) REFERENCES public.presale_pages(id) ON DELETE CASCADE;


--
-- Name: presale_signups presale_signups_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.presale_signups
    ADD CONSTRAINT presale_signups_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: profiles profiles_active_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_active_tenant_id_fkey FOREIGN KEY (active_tenant_id) REFERENCES public.tenants(id) ON DELETE SET NULL;


--
-- Name: profiles profiles_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: profit_fixed_costs profit_fixed_costs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profit_fixed_costs
    ADD CONSTRAINT profit_fixed_costs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: profit_payment_fees profit_payment_fees_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profit_payment_fees
    ADD CONSTRAINT profit_payment_fees_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: profit_settings profit_settings_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profit_settings
    ADD CONSTRAINT profit_settings_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: profit_shipping_costs profit_shipping_costs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.profit_shipping_costs
    ADD CONSTRAINT profit_shipping_costs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: push_outbox push_outbox_target_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_outbox
    ADD CONSTRAINT push_outbox_target_user_id_fkey FOREIGN KEY (target_user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: push_outbox push_outbox_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_outbox
    ADD CONSTRAINT push_outbox_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: push_subscriptions push_subscriptions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.push_subscriptions
    ADD CONSTRAINT push_subscriptions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: quick_replies quick_replies_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.quick_replies
    ADD CONSTRAINT quick_replies_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: reactivation_configs reactivation_configs_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reactivation_configs
    ADD CONSTRAINT reactivation_configs_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: reactivation_configs reactivation_configs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reactivation_configs
    ADD CONSTRAINT reactivation_configs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: reactivation_configs reactivation_configs_whatsapp_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reactivation_configs
    ADD CONSTRAINT reactivation_configs_whatsapp_integration_id_fkey FOREIGN KEY (whatsapp_integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: reactivation_cycle_steps reactivation_cycle_steps_config_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reactivation_cycle_steps
    ADD CONSTRAINT reactivation_cycle_steps_config_id_fkey FOREIGN KEY (config_id) REFERENCES public.reactivation_configs(id) ON DELETE CASCADE;


--
-- Name: reactivation_cycle_steps reactivation_cycle_steps_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reactivation_cycle_steps
    ADD CONSTRAINT reactivation_cycle_steps_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: reactivation_executions reactivation_executions_config_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reactivation_executions
    ADD CONSTRAINT reactivation_executions_config_id_fkey FOREIGN KEY (config_id) REFERENCES public.reactivation_configs(id) ON DELETE SET NULL;


--
-- Name: reactivation_executions reactivation_executions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reactivation_executions
    ADD CONSTRAINT reactivation_executions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: receptionist_configs receptionist_configs_target_column_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receptionist_configs
    ADD CONSTRAINT receptionist_configs_target_column_id_fkey FOREIGN KEY (target_column_id) REFERENCES public.kanban_columns(id) ON DELETE SET NULL;


--
-- Name: receptionist_configs receptionist_configs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.receptionist_configs
    ADD CONSTRAINT receptionist_configs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: rfm_alerts rfm_alerts_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_alerts
    ADD CONSTRAINT rfm_alerts_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: rfm_alerts rfm_alerts_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_alerts
    ADD CONSTRAINT rfm_alerts_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: rfm_audience_members rfm_audience_members_audience_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_audience_members
    ADD CONSTRAINT rfm_audience_members_audience_id_fkey FOREIGN KEY (audience_id) REFERENCES public.rfm_audiences(id) ON DELETE CASCADE;


--
-- Name: rfm_audience_members rfm_audience_members_snapshot_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_audience_members
    ADD CONSTRAINT rfm_audience_members_snapshot_id_fkey FOREIGN KEY (snapshot_id) REFERENCES public.customer_rfm_snapshots(id) ON DELETE CASCADE;


--
-- Name: rfm_audience_members rfm_audience_members_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_audience_members
    ADD CONSTRAINT rfm_audience_members_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: rfm_audiences rfm_audiences_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_audiences
    ADD CONSTRAINT rfm_audiences_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: rfm_audiences rfm_audiences_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_audiences
    ADD CONSTRAINT rfm_audiences_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: rfm_history_daily rfm_history_daily_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_history_daily
    ADD CONSTRAINT rfm_history_daily_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: rfm_history_daily rfm_history_daily_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_history_daily
    ADD CONSTRAINT rfm_history_daily_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: rfm_segment_changes rfm_segment_changes_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_segment_changes
    ADD CONSTRAINT rfm_segment_changes_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: rfm_segment_changes rfm_segment_changes_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_segment_changes
    ADD CONSTRAINT rfm_segment_changes_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: rfm_settings rfm_settings_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_settings
    ADD CONSTRAINT rfm_settings_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: rfm_settings rfm_settings_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.rfm_settings
    ADD CONSTRAINT rfm_settings_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: shipping_label_prints shipping_label_prints_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipping_label_prints
    ADD CONSTRAINT shipping_label_prints_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: shipping_label_prints shipping_label_prints_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shipping_label_prints
    ADD CONSTRAINT shipping_label_prints_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: short_links short_links_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.short_links
    ADD CONSTRAINT short_links_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tags tags_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tags
    ADD CONSTRAINT tags_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: team_invites team_invites_invited_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_invites
    ADD CONSTRAINT team_invites_invited_by_fkey FOREIGN KEY (invited_by) REFERENCES auth.users(id);


--
-- Name: team_invites team_invites_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_invites
    ADD CONSTRAINT team_invites_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: team_members team_members_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_members
    ADD CONSTRAINT team_members_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: team_members team_members_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.team_members
    ADD CONSTRAINT team_members_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: tenant_ai_credentials tenant_ai_credentials_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_ai_credentials
    ADD CONSTRAINT tenant_ai_credentials_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenant_api_keys tenant_api_keys_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_api_keys
    ADD CONSTRAINT tenant_api_keys_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenant_business_profiles tenant_business_profiles_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_business_profiles
    ADD CONSTRAINT tenant_business_profiles_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenant_knowledge_docs tenant_knowledge_docs_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_knowledge_docs
    ADD CONSTRAINT tenant_knowledge_docs_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenant_tokens tenant_tokens_plan_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_tokens
    ADD CONSTRAINT tenant_tokens_plan_id_fkey FOREIGN KEY (plan_id) REFERENCES public.token_plans(id);


--
-- Name: tenant_tokens tenant_tokens_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_tokens
    ADD CONSTRAINT tenant_tokens_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenant_webhooks tenant_webhooks_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_webhooks
    ADD CONSTRAINT tenant_webhooks_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenant_whitelabel tenant_whitelabel_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenant_whitelabel
    ADD CONSTRAINT tenant_whitelabel_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: tenants tenants_owner_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tenants
    ADD CONSTRAINT tenants_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES auth.users(id) ON DELETE CASCADE;


--
-- Name: token_transactions token_transactions_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.token_transactions
    ADD CONSTRAINT token_transactions_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: webhook_events webhook_events_channel_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_events
    ADD CONSTRAINT webhook_events_channel_id_fkey FOREIGN KEY (channel_id) REFERENCES public.whatsapp_channels(id) ON DELETE SET NULL;


--
-- Name: webhook_events webhook_events_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.webhook_events
    ADD CONSTRAINT webhook_events_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: whatsapp_channels whatsapp_channels_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_channels
    ADD CONSTRAINT whatsapp_channels_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE SET NULL;


--
-- Name: whatsapp_channels whatsapp_channels_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_channels
    ADD CONSTRAINT whatsapp_channels_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: whatsapp_health_alerts whatsapp_health_alerts_integration_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_health_alerts
    ADD CONSTRAINT whatsapp_health_alerts_integration_id_fkey FOREIGN KEY (integration_id) REFERENCES public.integrations(id) ON DELETE CASCADE;


--
-- Name: whatsapp_health_alerts whatsapp_health_alerts_tenant_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_health_alerts
    ADD CONSTRAINT whatsapp_health_alerts_tenant_id_fkey FOREIGN KEY (tenant_id) REFERENCES public.tenants(id) ON DELETE CASCADE;


--
-- Name: team_invites Admins can create invites; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can create invites" ON public.team_invites FOR INSERT TO authenticated WITH CHECK (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: team_invites Admins can delete invites; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can delete invites" ON public.team_invites FOR DELETE TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: team_members Admins can delete team members; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can delete team members" ON public.team_members FOR DELETE TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: member_permissions Admins can manage permissions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can manage permissions" ON public.member_permissions TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.team_members tm
  WHERE ((tm.id = member_permissions.team_member_id) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tm.tenant_id)))));


--
-- Name: team_members Admins can manage team members; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can manage team members" ON public.team_members FOR INSERT TO authenticated WITH CHECK (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: team_invites Admins can update invites; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can update invites" ON public.team_invites FOR UPDATE TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: team_members Admins can update team members; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can update team members" ON public.team_members FOR UPDATE TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: team_invites Admins can view tenant invites; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Admins can view tenant invites" ON public.team_invites FOR SELECT TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: token_plans Anyone can view active token plans; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Anyone can view active token plans" ON public.token_plans FOR SELECT USING ((is_active = true));


--
-- Name: email_events Authenticated can insert email events; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Authenticated can insert email events" ON public.email_events FOR INSERT TO authenticated WITH CHECK ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: tenants Owners can update their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Owners can update their tenant" ON public.tenants FOR UPDATE TO authenticated USING ((owner_id = ( SELECT auth.uid() AS uid)));


--
-- Name: order_notification_executions Service role can insert order_notification_executions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Service role can insert order_notification_executions" ON public.order_notification_executions FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_event_log Service role full access on event log; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Service role full access on event log" ON public.instagram_event_log TO service_role USING (true) WITH CHECK (true);


--
-- Name: instagram_webhook_deliveries Service role full access on webhook deliveries; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Service role full access on webhook deliveries" ON public.instagram_webhook_deliveries TO service_role USING (true) WITH CHECK (true);


--
-- Name: me_auto_sync_configs Service role full access to ME auto-sync configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Service role full access to ME auto-sync configs" ON public.me_auto_sync_configs TO authenticated USING ((( SELECT auth.role() AS role) = 'service_role'::text));


--
-- Name: bling_situacoes Service role full access to bling_situacoes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Service role full access to bling_situacoes" ON public.bling_situacoes TO service_role USING (true) WITH CHECK (true);


--
-- Name: email_campaign_logs System can create logs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "System can create logs" ON public.email_campaign_logs FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: ai_assistant_configs Tenant admins can manage ai_assistant_configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage ai_assistant_configs" ON public.ai_assistant_configs TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: bling_connections Tenant admins can manage bling_connections; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage bling_connections" ON public.bling_connections TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)) WITH CHECK (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: business_hours Tenant admins can manage business hours; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage business hours" ON public.business_hours TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: tenant_business_profiles Tenant admins can manage business profile; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage business profile" ON public.tenant_business_profiles TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id))) WITH CHECK (((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: cashback_exclusions Tenant admins can manage cashback exclusions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage cashback exclusions" ON public.cashback_exclusions TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id))) WITH CHECK (((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: cashback_configs Tenant admins can manage cashback_configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage cashback_configs" ON public.cashback_configs TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'automations'::public.module_permission, true) AS has_module_permission)));


--
-- Name: cashback_executions Tenant admins can manage cashback_executions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage cashback_executions" ON public.cashback_executions TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'automations'::public.module_permission, true) AS has_module_permission)));


--
-- Name: cashback_reminders Tenant admins can manage cashback_reminders; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage cashback_reminders" ON public.cashback_reminders TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'automations'::public.module_permission, true) AS has_module_permission)));


--
-- Name: whatsapp_channels Tenant admins can manage channels; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage channels" ON public.whatsapp_channels TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: contacts Tenant admins can manage contacts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage contacts" ON public.contacts TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id))) WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: email_integrations Tenant admins can manage email_integrations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage email_integrations" ON public.email_integrations TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'integrations'::public.module_permission, true) AS has_module_permission))) WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'integrations'::public.module_permission, true) AS has_module_permission)));


--
-- Name: generated_coupons Tenant admins can manage generated_coupons; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage generated_coupons" ON public.generated_coupons TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'coupons'::public.module_permission, true) AS has_module_permission))) WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'coupons'::public.module_permission, true) AS has_module_permission)));


--
-- Name: inboxes Tenant admins can manage inboxes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage inboxes" ON public.inboxes TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: instagram_channel_capabilities Tenant admins can manage instagram capabilities; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage instagram capabilities" ON public.instagram_channel_capabilities TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id))) WITH CHECK (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: instagram_channels Tenant admins can manage instagram channels; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage instagram channels" ON public.instagram_channels TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id))) WITH CHECK (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: integrations Tenant admins can manage integrations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage integrations" ON public.integrations TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'integrations'::public.module_permission, true) AS has_module_permission))) WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'integrations'::public.module_permission, true) AS has_module_permission)));


--
-- Name: kanban_columns Tenant admins can manage kanban_columns; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage kanban_columns" ON public.kanban_columns TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: tenant_knowledge_docs Tenant admins can manage knowledge docs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage knowledge docs" ON public.tenant_knowledge_docs TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id))) WITH CHECK (((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: me_shipments Tenant admins can manage me_shipments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage me_shipments" ON public.me_shipments TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'sales'::public.module_permission, true) AS has_module_permission)));


--
-- Name: melhor_envio_tokens Tenant admins can manage melhor_envio_tokens; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage melhor_envio_tokens" ON public.melhor_envio_tokens TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: message_queue Tenant admins can manage message queue; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage message queue" ON public.message_queue TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id))) WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: order_notification_configs Tenant admins can manage order_notification_configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage order_notification_configs" ON public.order_notification_configs TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'automations'::public.module_permission, true) AS has_module_permission)));


--
-- Name: order_notification_executions Tenant admins can manage order_notification_executions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage order_notification_executions" ON public.order_notification_executions TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'automations'::public.module_permission, true) AS has_module_permission)));


--
-- Name: order_notification_status_rules Tenant admins can manage order_notification_status_rules; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage order_notification_status_rules" ON public.order_notification_status_rules TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'automations'::public.module_permission, true) AS has_module_permission)));


--
-- Name: tenant_tokens Tenant admins can manage token balance; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage token balance" ON public.tenant_tokens TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: token_transactions Tenant admins can manage token transactions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can manage token transactions" ON public.token_transactions TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: whatsapp_channels Tenant admins can view channels; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can view channels" ON public.whatsapp_channels FOR SELECT TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: circuit_breaker_state Tenant admins can view circuit breaker state; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can view circuit breaker state" ON public.circuit_breaker_state FOR SELECT TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: dead_letter_queue Tenant admins can view dead letters; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can view dead letters" ON public.dead_letter_queue FOR SELECT TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: function_metrics Tenant admins can view function metrics; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can view function metrics" ON public.function_metrics FOR SELECT TO authenticated USING (((tenant_id IS NULL) OR public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: google_ads_audit_log Tenant admins can view google ads audit log; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant admins can view google ads audit log" ON public.google_ads_audit_log FOR SELECT TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)) AND public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id)));


--
-- Name: abandonment_flows Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.abandonment_flows TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: cashback_configs Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.cashback_configs TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: contact_custom_field_values Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.contact_custom_field_values TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: contact_custom_fields Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.contact_custom_fields TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: contact_merges Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.contact_merges TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: contact_policies Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.contact_policies TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: crm_segments Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.crm_segments TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_campaign_conversions Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.email_campaign_conversions FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: email_campaign_logs Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.email_campaign_logs TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_campaigns Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.email_campaigns TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_events Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.email_events TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_suppression_list Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.email_suppression_list TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_templates Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.email_templates TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: generated_coupons Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.generated_coupons TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: inbox_routing_rules Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.inbox_routing_rules TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_marketing_settings Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.li_marketing_settings TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: tenant_api_keys Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.tenant_api_keys TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: tenant_webhooks Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.tenant_webhooks TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: tenant_whitelabel Tenant isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation" ON public.tenant_whitelabel TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_integration_senders Tenant isolation for email_integration_senders; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation for email_integration_senders" ON public.email_integration_senders TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: reactivation_configs Tenant isolation for reactivation_configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation for reactivation_configs" ON public.reactivation_configs TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: reactivation_executions Tenant isolation for reactivation_executions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation for reactivation_executions" ON public.reactivation_executions TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_blocked_users Tenant isolation on instagram_blocked_users; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation on instagram_blocked_users" ON public.instagram_blocked_users TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_channel_insights Tenant isolation on instagram_channel_insights; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation on instagram_channel_insights" ON public.instagram_channel_insights TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_comment_queue Tenant isolation on instagram_comment_queue; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation on instagram_comment_queue" ON public.instagram_comment_queue TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_content Tenant isolation on instagram_content; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation on instagram_content" ON public.instagram_content TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_media_insights Tenant isolation on instagram_media_insights; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation on instagram_media_insights" ON public.instagram_media_insights TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_metrics_daily Tenant isolation on instagram_metrics_daily; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation on instagram_metrics_daily" ON public.instagram_metrics_daily TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_term_blacklist Tenant isolation on instagram_term_blacklist; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant isolation on instagram_term_blacklist" ON public.instagram_term_blacklist TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: notification_settings Tenant members can create notification settings; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can create notification settings" ON public.notification_settings FOR INSERT TO authenticated WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: customer_rfm_category_snapshots Tenant members can delete category RFM snapshots; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can delete category RFM snapshots" ON public.customer_rfm_category_snapshots FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: reactivation_cycle_steps Tenant members can delete cycle steps; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can delete cycle steps" ON public.reactivation_cycle_steps FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: customer_rfm_category_snapshots Tenant members can insert category RFM snapshots; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can insert category RFM snapshots" ON public.customer_rfm_category_snapshots FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: reactivation_cycle_steps Tenant members can insert cycle steps; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can insert cycle steps" ON public.reactivation_cycle_steps FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_outbox Tenant members can insert into instagram outbox; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can insert into instagram outbox" ON public.instagram_outbox FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: contact_blocks Tenant members can manage blocks; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can manage blocks" ON public.contact_blocks TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: conversation_events Tenant members can manage conversation events; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can manage conversation events" ON public.conversation_events TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: conversation_tags Tenant members can manage conversation tags; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can manage conversation tags" ON public.conversation_tags TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.conversations c
  WHERE ((c.id = conversation_tags.conversation_id) AND (c.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))))));


--
-- Name: conversations Tenant members can manage conversations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can manage conversations" ON public.conversations TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_contacts Tenant members can manage instagram contacts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can manage instagram contacts" ON public.instagram_contacts TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_messages Tenant members can manage instagram messages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can manage instagram messages" ON public.instagram_messages TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_threads Tenant members can manage instagram threads; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can manage instagram threads" ON public.instagram_threads TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: messages Tenant members can manage messages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can manage messages" ON public.messages TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))) WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: tags Tenant members can manage tags; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can manage tags" ON public.tags TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: leads Tenant members can manage their leads; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can manage their leads" ON public.leads TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))) WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: reactivation_cycle_steps Tenant members can update cycle steps; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can update cycle steps" ON public.reactivation_cycle_steps FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: notification_settings Tenant members can update notification settings; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can update notification settings" ON public.notification_settings FOR UPDATE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: ai_assistant_configs Tenant members can view ai_assistant_configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view ai_assistant_configs" ON public.ai_assistant_configs FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: contact_blocks Tenant members can view blocks; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view blocks" ON public.contact_blocks FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: cashback_configs Tenant members can view cashback_configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view cashback_configs" ON public.cashback_configs FOR SELECT TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'automations'::public.module_permission) AS has_module_permission)));


--
-- Name: cashback_executions Tenant members can view cashback_executions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view cashback_executions" ON public.cashback_executions FOR SELECT TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'automations'::public.module_permission) AS has_module_permission)));


--
-- Name: cashback_reminders Tenant members can view cashback_reminders; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view cashback_reminders" ON public.cashback_reminders FOR SELECT TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'automations'::public.module_permission) AS has_module_permission)));


--
-- Name: customer_rfm_category_snapshots Tenant members can view category RFM snapshots; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view category RFM snapshots" ON public.customer_rfm_category_snapshots FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: contacts Tenant members can view contacts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view contacts" ON public.contacts FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: conversation_tags Tenant members can view conversation tags; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view conversation tags" ON public.conversation_tags FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.conversations c
  WHERE ((c.id = conversation_tags.conversation_id) AND (c.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))))));


--
-- Name: conversations Tenant members can view conversations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view conversations" ON public.conversations FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: reactivation_cycle_steps Tenant members can view cycle steps; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view cycle steps" ON public.reactivation_cycle_steps FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: generated_coupons Tenant members can view generated_coupons; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view generated_coupons" ON public.generated_coupons FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'coupons'::public.module_permission) AS has_module_permission)));


--
-- Name: google_ads_account_budget Tenant members can view google ads account budget; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google ads account budget" ON public.google_ads_account_budget FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_accounts Tenant members can view google ads accounts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google ads accounts" ON public.google_ads_accounts FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_campaign_targets Tenant members can view google ads campaign targets; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google ads campaign targets" ON public.google_ads_campaign_targets FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_campaigns Tenant members can view google ads campaigns; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google ads campaigns" ON public.google_ads_campaigns FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_conversion_actions Tenant members can view google ads conversion actions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google ads conversion actions" ON public.google_ads_conversion_actions FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_conversion_monthly Tenant members can view google ads conversion monthly; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google ads conversion monthly" ON public.google_ads_conversion_monthly FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_campaign_daily Tenant members can view google ads daily metrics; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google ads daily metrics" ON public.google_ads_campaign_daily FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_recommendations Tenant members can view google ads recommendations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google ads recommendations" ON public.google_ads_recommendations FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_action_outcomes Tenant members can view google_ads_action_outcomes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_action_outcomes" ON public.google_ads_action_outcomes FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_ad_groups Tenant members can view google_ads_ad_groups; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_ad_groups" ON public.google_ads_ad_groups FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_ads Tenant members can view google_ads_ads; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_ads" ON public.google_ads_ads FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_asset_group_assets Tenant members can view google_ads_asset_group_assets; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_asset_group_assets" ON public.google_ads_asset_group_assets FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_asset_groups Tenant members can view google_ads_asset_groups; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_asset_groups" ON public.google_ads_asset_groups FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_bidding_strategies Tenant members can view google_ads_bidding_strategies; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_bidding_strategies" ON public.google_ads_bidding_strategies FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_campaign_conversions Tenant members can view google_ads_campaign_conversions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_campaign_conversions" ON public.google_ads_campaign_conversions FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_changes Tenant members can view google_ads_changes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_changes" ON public.google_ads_changes FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_conversion_goals Tenant members can view google_ads_conversion_goals; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_conversion_goals" ON public.google_ads_conversion_goals FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_demographics Tenant members can view google_ads_demographics; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_demographics" ON public.google_ads_demographics FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_device_monthly Tenant members can view google_ads_device_monthly; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_device_monthly" ON public.google_ads_device_monthly FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_geo_stats Tenant members can view google_ads_geo_stats; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_geo_stats" ON public.google_ads_geo_stats FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_google_recommendations Tenant members can view google_ads_google_recommendations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_google_recommendations" ON public.google_ads_google_recommendations FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_hour_stats Tenant members can view google_ads_hour_stats; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_hour_stats" ON public.google_ads_hour_stats FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_impression_share Tenant members can view google_ads_impression_share; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_impression_share" ON public.google_ads_impression_share FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_keywords Tenant members can view google_ads_keywords; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_keywords" ON public.google_ads_keywords FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_landing_pages Tenant members can view google_ads_landing_pages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_landing_pages" ON public.google_ads_landing_pages FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_negatives Tenant members can view google_ads_negatives; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_negatives" ON public.google_ads_negatives FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_offline_conversions Tenant members can view google_ads_offline_conversions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_offline_conversions" ON public.google_ads_offline_conversions FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_products Tenant members can view google_ads_products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_products" ON public.google_ads_products FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_search_terms Tenant members can view google_ads_search_terms; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_search_terms" ON public.google_ads_search_terms FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_unit_economics Tenant members can view google_ads_unit_economics; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_unit_economics" ON public.google_ads_unit_economics FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: google_ads_user_lists Tenant members can view google_ads_user_lists; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view google_ads_user_lists" ON public.google_ads_user_lists FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: instagram_channel_capabilities Tenant members can view instagram capabilities; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view instagram capabilities" ON public.instagram_channel_capabilities FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_channels Tenant members can view instagram channels; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view instagram channels" ON public.instagram_channels FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_contacts Tenant members can view instagram contacts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view instagram contacts" ON public.instagram_contacts FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_messages Tenant members can view instagram messages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view instagram messages" ON public.instagram_messages FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_outbox Tenant members can view instagram outbox; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view instagram outbox" ON public.instagram_outbox FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_threads Tenant members can view instagram threads; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view instagram threads" ON public.instagram_threads FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: integrations Tenant members can view integrations; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view integrations" ON public.integrations FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'integrations'::public.module_permission) AS has_module_permission)));


--
-- Name: kanban_columns Tenant members can view kanban_columns; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view kanban_columns" ON public.kanban_columns FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: me_shipments Tenant members can view me_shipments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view me_shipments" ON public.me_shipments FOR SELECT TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'sales'::public.module_permission) AS has_module_permission)));


--
-- Name: messages Tenant members can view messages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view messages" ON public.messages FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: notification_settings Tenant members can view notification settings; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view notification settings" ON public.notification_settings FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: order_notification_configs Tenant members can view order_notification_configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view order_notification_configs" ON public.order_notification_configs FOR SELECT TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'automations'::public.module_permission) AS has_module_permission)));


--
-- Name: order_notification_executions Tenant members can view order_notification_executions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view order_notification_executions" ON public.order_notification_executions FOR SELECT TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'automations'::public.module_permission) AS has_module_permission)));


--
-- Name: order_notification_status_rules Tenant members can view order_notification_status_rules; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view order_notification_status_rules" ON public.order_notification_status_rules FOR SELECT TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND ( SELECT public.has_module_permission(auth.uid(), 'automations'::public.module_permission) AS has_module_permission)));


--
-- Name: outbound_queue Tenant members can view outbound queue; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view outbound queue" ON public.outbound_queue FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: member_permissions Tenant members can view permissions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view permissions" ON public.member_permissions FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.team_members tm
  WHERE ((tm.id = member_permissions.team_member_id) AND (tm.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))))));


--
-- Name: tags Tenant members can view tags; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view tags" ON public.tags FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: team_members Tenant members can view team; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view team" ON public.team_members FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: inboxes Tenant members can view their inboxes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view their inboxes" ON public.inboxes FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: message_queue Tenant members can view their message queue; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view their message queue" ON public.message_queue FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: tenant_tokens Tenant members can view their token balance; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view their token balance" ON public.tenant_tokens FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: token_transactions Tenant members can view their token transactions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view their token transactions" ON public.token_transactions FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: webhook_events Tenant members can view webhook events; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant members can view webhook events" ON public.webhook_events FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: abandonment_flow_sends Tenant select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant select" ON public.abandonment_flow_sends FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: customer_touches Tenant select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant select" ON public.customer_touches FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: domain_event_deliveries Tenant select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant select" ON public.domain_event_deliveries FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.domain_events e
  WHERE ((e.id = domain_event_deliveries.event_id) AND (e.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))))));


--
-- Name: domain_events Tenant select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant select" ON public.domain_events FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_abandonment_campaigns Tenant select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant select" ON public.li_abandonment_campaigns FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_group_job_items Tenant select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant select" ON public.li_group_job_items FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_group_jobs Tenant select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant select" ON public.li_group_jobs FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_marketing_outbox Tenant select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant select" ON public.li_marketing_outbox FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_native_toggle_log Tenant select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant select" ON public.li_native_toggle_log FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_newsletter_scan_state Tenant select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant select" ON public.li_newsletter_scan_state FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_newsletter_subscribers Tenant select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant select" ON public.li_newsletter_subscribers FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_waitlist_snapshots Tenant select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant select" ON public.li_waitlist_snapshots FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: ai_agent_column_assignments Tenant users can create agent assignments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant users can create agent assignments" ON public.ai_agent_column_assignments FOR INSERT TO authenticated WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: ai_agent_column_assignments Tenant users can delete agent assignments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant users can delete agent assignments" ON public.ai_agent_column_assignments FOR DELETE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: instagram_event_log Tenant users can read own event logs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant users can read own event logs" ON public.instagram_event_log FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: ai_agent_column_assignments Tenant users can update agent assignments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant users can update agent assignments" ON public.ai_agent_column_assignments FOR UPDATE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: ai_agent_column_assignments Tenant users can view agent assignments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenant users can view agent assignments" ON public.ai_agent_column_assignments FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: tenant_ai_credentials Tenants can delete their own AI credentials; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenants can delete their own AI credentials" ON public.tenant_ai_credentials FOR DELETE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: tenant_ai_credentials Tenants can insert their own AI credentials; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenants can insert their own AI credentials" ON public.tenant_ai_credentials FOR INSERT TO authenticated WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: ai_usage_logs Tenants can insert their own AI usage logs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenants can insert their own AI usage logs" ON public.ai_usage_logs FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: tenant_ai_credentials Tenants can update their own AI credentials; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenants can update their own AI credentials" ON public.tenant_ai_credentials FOR UPDATE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: cashback_balances Tenants can view their cashback balances; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenants can view their cashback balances" ON public.cashback_balances FOR SELECT TO authenticated USING ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: ai_usage_logs Tenants can view their own AI usage logs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenants can view their own AI usage logs" ON public.ai_usage_logs FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: ai_provider_health Tenants can view their own provider health; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Tenants can view their own provider health" ON public.ai_provider_health FOR SELECT TO authenticated USING (((tenant_id IN ( SELECT team_members.tenant_id
   FROM public.team_members
  WHERE (team_members.user_id = ( SELECT auth.uid() AS uid)))) OR (tenant_id IN ( SELECT tenants.id
   FROM public.tenants
  WHERE (tenants.owner_id = ( SELECT auth.uid() AS uid))))));


--
-- Name: ai_agents Users can create AI agents for their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can create AI agents for their tenant" ON public.ai_agents FOR INSERT TO authenticated WITH CHECK ((tenant_id IN ( SELECT team_members.tenant_id
   FROM public.team_members
  WHERE (team_members.user_id = ( SELECT auth.uid() AS uid)))));


--
-- Name: ai_agents Users can create ai_agents for their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can create ai_agents for their tenant" ON public.ai_agents FOR INSERT TO authenticated WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: campaign_contacts Users can create campaign contacts for their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can create campaign contacts for their tenant" ON public.campaign_contacts FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bulk_campaigns Users can create campaigns for their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can create campaigns for their tenant" ON public.bulk_campaigns FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_campaigns Users can create campaigns in their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can create campaigns in their tenant" ON public.email_campaigns FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_templates Users can create templates in their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can create templates in their tenant" ON public.email_templates FOR INSERT TO authenticated WITH CHECK (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND (is_system = false)));


--
-- Name: tenants Users can create their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can create their tenant" ON public.tenants FOR INSERT TO authenticated WITH CHECK ((owner_id = ( SELECT auth.uid() AS uid)));


--
-- Name: email_campaigns Users can delete campaigns in their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete campaigns in their tenant" ON public.email_campaigns FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: me_auto_sync_configs Users can delete own ME auto-sync configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete own ME auto-sync configs" ON public.me_auto_sync_configs FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: customer_rfm_snapshots Users can delete own tenant RFM data; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete own tenant RFM data" ON public.customer_rfm_snapshots FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: crm_segments Users can delete own tenant segments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete own tenant segments" ON public.crm_segments FOR DELETE TO authenticated USING ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_suppression_list Users can delete own tenant suppression; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete own tenant suppression" ON public.email_suppression_list FOR DELETE TO authenticated USING ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: ai_agents Users can delete their tenant ai_agents; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant ai_agents" ON public.ai_agents FOR DELETE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: auto_messages Users can delete their tenant auto messages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant auto messages" ON public.auto_messages FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: birthday_configs Users can delete their tenant birthday configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant birthday configs" ON public.birthday_configs FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_customers Users can delete their tenant bling_customers; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant bling_customers" ON public.bling_customers FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_order_items Users can delete their tenant bling_order_items; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant bling_order_items" ON public.bling_order_items FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_orders Users can delete their tenant bling_orders; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant bling_orders" ON public.bling_orders FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_products Users can delete their tenant bling_products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant bling_products" ON public.bling_products FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: campaign_contacts Users can delete their tenant campaign contacts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant campaign contacts" ON public.campaign_contacts FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bulk_campaigns Users can delete their tenant campaigns; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant campaigns" ON public.bulk_campaigns FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: quick_replies Users can delete their tenant quick replies; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant quick replies" ON public.quick_replies FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: receptionist_configs Users can delete their tenant receptionist config; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant receptionist config" ON public.receptionist_configs FOR DELETE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: rfm_audiences Users can delete their tenant rfm_audiences; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant rfm_audiences" ON public.rfm_audiences FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_templates Users can delete their tenant templates; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant templates" ON public.email_templates FOR DELETE TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND (is_system = false)));


--
-- Name: ai_agents Users can delete their tenant's AI agents; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant's AI agents" ON public.ai_agents FOR DELETE TO authenticated USING ((tenant_id IN ( SELECT team_members.tenant_id
   FROM public.team_members
  WHERE (team_members.user_id = ( SELECT auth.uid() AS uid)))));


--
-- Name: bling_connections Users can delete their tenant's bling connections; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can delete their tenant's bling connections" ON public.bling_connections FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: auto_messages Users can insert auto messages for their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert auto messages for their tenant" ON public.auto_messages FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: birthday_executions Users can insert birthday executions for their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert birthday executions for their tenant" ON public.birthday_executions FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: me_sync_jobs Users can insert me_sync_jobs for their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert me_sync_jobs for their tenant" ON public.me_sync_jobs FOR INSERT TO authenticated WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: me_auto_sync_configs Users can insert own ME auto-sync configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert own ME auto-sync configs" ON public.me_auto_sync_configs FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: customer_rfm_snapshots Users can insert own tenant RFM data; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert own tenant RFM data" ON public.customer_rfm_snapshots FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_events Users can insert own tenant events; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert own tenant events" ON public.email_events FOR INSERT TO authenticated WITH CHECK ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: crm_segments Users can insert own tenant segments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert own tenant segments" ON public.crm_segments FOR INSERT TO authenticated WITH CHECK ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_situacoes Users can insert own tenant situacoes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert own tenant situacoes" ON public.bling_situacoes FOR INSERT TO authenticated WITH CHECK ((tenant_id IN ( SELECT team_members.tenant_id
   FROM public.team_members
  WHERE (team_members.user_id = ( SELECT auth.uid() AS uid)))));


--
-- Name: email_suppression_list Users can insert own tenant suppression; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert own tenant suppression" ON public.email_suppression_list FOR INSERT TO authenticated WITH CHECK ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: quick_replies Users can insert quick replies for their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert quick replies for their tenant" ON public.quick_replies FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: profiles Users can insert their own profile; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert their own profile" ON public.profiles FOR INSERT TO authenticated WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));


--
-- Name: birthday_configs Users can insert their tenant birthday configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert their tenant birthday configs" ON public.birthday_configs FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_customers Users can insert their tenant bling_customers; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert their tenant bling_customers" ON public.bling_customers FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_order_items Users can insert their tenant bling_order_items; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert their tenant bling_order_items" ON public.bling_order_items FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_orders Users can insert their tenant bling_orders; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert their tenant bling_orders" ON public.bling_orders FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_products Users can insert their tenant bling_products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert their tenant bling_products" ON public.bling_products FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_sync_jobs Users can insert their tenant bling_sync_jobs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert their tenant bling_sync_jobs" ON public.bling_sync_jobs FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_sync_logs Users can insert their tenant bling_sync_logs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert their tenant bling_sync_logs" ON public.bling_sync_logs FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: receptionist_configs Users can insert their tenant receptionist config; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert their tenant receptionist config" ON public.receptionist_configs FOR INSERT TO authenticated WITH CHECK (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: rfm_audiences Users can insert their tenant rfm_audiences; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert their tenant rfm_audiences" ON public.rfm_audiences FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_connections Users can insert their tenant's bling connections; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can insert their tenant's bling connections" ON public.bling_connections FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: oauth_states Users can manage their own oauth_states; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can manage their own oauth_states" ON public.oauth_states TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));


--
-- Name: me_sync_jobs Users can manage their tenant me_sync_jobs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can manage their tenant me_sync_jobs" ON public.me_sync_jobs TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: order_notification_configs Users can manage their tenant order_notification_configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can manage their tenant order_notification_configs" ON public.order_notification_configs TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: order_notification_status_rules Users can manage their tenant order_notification_status_rules; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can manage their tenant order_notification_status_rules" ON public.order_notification_status_rules TO authenticated USING ((config_id IN ( SELECT order_notification_configs.id
   FROM public.order_notification_configs
  WHERE (order_notification_configs.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: rfm_audience_members Users can manage their tenant rfm_audience_members; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can manage their tenant rfm_audience_members" ON public.rfm_audience_members TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: crm_segments Users can manage their tenant segments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can manage their tenant segments" ON public.crm_segments TO authenticated USING ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: birthday_executions Users can update birthday executions for their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update birthday executions for their tenant" ON public.birthday_executions FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_campaigns Users can update campaigns in their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update campaigns in their tenant" ON public.email_campaigns FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: me_auto_sync_configs Users can update own ME auto-sync configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update own ME auto-sync configs" ON public.me_auto_sync_configs FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: customer_rfm_snapshots Users can update own tenant RFM data; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update own tenant RFM data" ON public.customer_rfm_snapshots FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: crm_segments Users can update own tenant segments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update own tenant segments" ON public.crm_segments FOR UPDATE TO authenticated USING ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_situacoes Users can update own tenant situacoes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update own tenant situacoes" ON public.bling_situacoes FOR UPDATE TO authenticated USING ((tenant_id IN ( SELECT team_members.tenant_id
   FROM public.team_members
  WHERE (team_members.user_id = ( SELECT auth.uid() AS uid)))));


--
-- Name: email_suppression_list Users can update own tenant suppression; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update own tenant suppression" ON public.email_suppression_list FOR UPDATE TO authenticated USING ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: profiles Users can update their own profile; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their own profile" ON public.profiles FOR UPDATE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));


--
-- Name: ai_agents Users can update their tenant ai_agents; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant ai_agents" ON public.ai_agents FOR UPDATE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: auto_messages Users can update their tenant auto messages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant auto messages" ON public.auto_messages FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: birthday_configs Users can update their tenant birthday configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant birthday configs" ON public.birthday_configs FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_customers Users can update their tenant bling_customers; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant bling_customers" ON public.bling_customers FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_order_items Users can update their tenant bling_order_items; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant bling_order_items" ON public.bling_order_items FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_orders Users can update their tenant bling_orders; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant bling_orders" ON public.bling_orders FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_products Users can update their tenant bling_products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant bling_products" ON public.bling_products FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_sync_jobs Users can update their tenant bling_sync_jobs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant bling_sync_jobs" ON public.bling_sync_jobs FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_sync_logs Users can update their tenant bling_sync_logs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant bling_sync_logs" ON public.bling_sync_logs FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: campaign_contacts Users can update their tenant campaign contacts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant campaign contacts" ON public.campaign_contacts FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bulk_campaigns Users can update their tenant campaigns; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant campaigns" ON public.bulk_campaigns FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: me_sync_jobs Users can update their tenant me_sync_jobs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant me_sync_jobs" ON public.me_sync_jobs FOR UPDATE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: quick_replies Users can update their tenant quick replies; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant quick replies" ON public.quick_replies FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: receptionist_configs Users can update their tenant receptionist config; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant receptionist config" ON public.receptionist_configs FOR UPDATE TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: rfm_alerts Users can update their tenant rfm_alerts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant rfm_alerts" ON public.rfm_alerts FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: rfm_audiences Users can update their tenant rfm_audiences; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant rfm_audiences" ON public.rfm_audiences FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_templates Users can update their tenant templates; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant templates" ON public.email_templates FOR UPDATE TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) AND (is_system = false)));


--
-- Name: ai_agents Users can update their tenant's AI agents; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant's AI agents" ON public.ai_agents FOR UPDATE TO authenticated USING ((tenant_id IN ( SELECT team_members.tenant_id
   FROM public.team_members
  WHERE (team_members.user_id = ( SELECT auth.uid() AS uid)))));


--
-- Name: bling_connections Users can update their tenant's bling connections; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can update their tenant's bling connections" ON public.bling_connections FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_campaigns Users can view campaigns in their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view campaigns in their tenant" ON public.email_campaigns FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_campaign_logs Users can view logs in their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view logs in their tenant" ON public.email_campaign_logs FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: me_auto_sync_configs Users can view own ME auto-sync configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own ME auto-sync configs" ON public.me_auto_sync_configs FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: customer_rfm_snapshots Users can view own tenant RFM data; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own tenant RFM data" ON public.customer_rfm_snapshots FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_events Users can view own tenant events; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own tenant events" ON public.email_events FOR SELECT TO authenticated USING ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: crm_segments Users can view own tenant segments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own tenant segments" ON public.crm_segments FOR SELECT TO authenticated USING ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_situacoes Users can view own tenant situacoes; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own tenant situacoes" ON public.bling_situacoes FOR SELECT TO authenticated USING ((tenant_id IN ( SELECT team_members.tenant_id
   FROM public.team_members
  WHERE (team_members.user_id = ( SELECT auth.uid() AS uid)))));


--
-- Name: email_suppression_list Users can view own tenant suppression list; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view own tenant suppression list" ON public.email_suppression_list FOR SELECT TO authenticated USING ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_templates Users can view templates in their tenant or system templates; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view templates in their tenant or system templates" ON public.email_templates FOR SELECT TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)) OR (is_system = true)));


--
-- Name: profiles Users can view their own profile; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their own profile" ON public.profiles FOR SELECT TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));


--
-- Name: tenants Users can view their tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant" ON public.tenants FOR SELECT TO authenticated USING (((owner_id = ( SELECT auth.uid() AS uid)) OR (id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: ai_agents Users can view their tenant ai_agents; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant ai_agents" ON public.ai_agents FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: auto_messages Users can view their tenant auto messages; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant auto messages" ON public.auto_messages FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: birthday_configs Users can view their tenant birthday configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant birthday configs" ON public.birthday_configs FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: birthday_executions Users can view their tenant birthday executions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant birthday executions" ON public.birthday_executions FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_customers Users can view their tenant bling_customers; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant bling_customers" ON public.bling_customers FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_order_items Users can view their tenant bling_order_items; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant bling_order_items" ON public.bling_order_items FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_orders Users can view their tenant bling_orders; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant bling_orders" ON public.bling_orders FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_products Users can view their tenant bling_products; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant bling_products" ON public.bling_products FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_sync_jobs Users can view their tenant bling_sync_jobs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant bling_sync_jobs" ON public.bling_sync_jobs FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_sync_logs Users can view their tenant bling_sync_logs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant bling_sync_logs" ON public.bling_sync_logs FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_webhook_events Users can view their tenant bling_webhook_events; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant bling_webhook_events" ON public.bling_webhook_events FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: campaign_contacts Users can view their tenant campaign contacts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant campaign contacts" ON public.campaign_contacts FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bulk_campaigns Users can view their tenant campaigns; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant campaigns" ON public.bulk_campaigns FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_events Users can view their tenant email events; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant email events" ON public.email_events FOR SELECT TO authenticated USING ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: me_sync_jobs Users can view their tenant me_sync_jobs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant me_sync_jobs" ON public.me_sync_jobs FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: order_notification_configs Users can view their tenant order_notification_configs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant order_notification_configs" ON public.order_notification_configs FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: order_notification_executions Users can view their tenant order_notification_executions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant order_notification_executions" ON public.order_notification_executions FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: order_notification_status_rules Users can view their tenant order_notification_status_rules; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant order_notification_status_rules" ON public.order_notification_status_rules FOR SELECT TO authenticated USING ((config_id IN ( SELECT order_notification_configs.id
   FROM public.order_notification_configs
  WHERE (order_notification_configs.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: quick_replies Users can view their tenant quick replies; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant quick replies" ON public.quick_replies FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: receptionist_configs Users can view their tenant receptionist config; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant receptionist config" ON public.receptionist_configs FOR SELECT TO authenticated USING (((( SELECT auth.uid() AS uid) IS NOT NULL) AND (tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))));


--
-- Name: rfm_alerts Users can view their tenant rfm_alerts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant rfm_alerts" ON public.rfm_alerts FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: rfm_audience_members Users can view their tenant rfm_audience_members; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant rfm_audience_members" ON public.rfm_audience_members FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: rfm_audiences Users can view their tenant rfm_audiences; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant rfm_audiences" ON public.rfm_audiences FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: crm_segments Users can view their tenant segments; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant segments" ON public.crm_segments FOR SELECT TO authenticated USING ((tenant_id IN ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: ai_agents Users can view their tenant's AI agents; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant's AI agents" ON public.ai_agents FOR SELECT TO authenticated USING ((tenant_id IN ( SELECT team_members.tenant_id
   FROM public.team_members
  WHERE (team_members.user_id = ( SELECT auth.uid() AS uid)))));


--
-- Name: business_hours Users can view their tenant's business hours; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant's business hours" ON public.business_hours FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: tenant_business_profiles Users can view their tenant's business profile; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant's business profile" ON public.tenant_business_profiles FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: cashback_credits Users can view their tenant's cashback credits; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant's cashback credits" ON public.cashback_credits FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: cashback_exclusions Users can view their tenant's cashback exclusions; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant's cashback exclusions" ON public.cashback_exclusions FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: tenant_knowledge_docs Users can view their tenant's knowledge docs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "Users can view their tenant's knowledge docs" ON public.tenant_knowledge_docs FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: abandonment_flow_sends; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.abandonment_flow_sends ENABLE ROW LEVEL SECURITY;

--
-- Name: abandonment_flows; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.abandonment_flows ENABLE ROW LEVEL SECURITY;

--
-- Name: tenant_ai_credentials admin_only_ai_credentials_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_only_ai_credentials_select ON public.tenant_ai_credentials FOR SELECT TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: bling_connections admin_only_bling_connections_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_only_bling_connections_select ON public.bling_connections FOR SELECT TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: email_integrations admin_only_email_integrations_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY admin_only_email_integrations_select ON public.email_integrations FOR SELECT TO authenticated USING (public.is_tenant_admin(( SELECT auth.uid() AS uid), tenant_id));


--
-- Name: ai_agent_column_assignments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ai_agent_column_assignments ENABLE ROW LEVEL SECURITY;

--
-- Name: ai_agents; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ai_agents ENABLE ROW LEVEL SECURITY;

--
-- Name: ai_assistant_configs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ai_assistant_configs ENABLE ROW LEVEL SECURITY;

--
-- Name: ai_provider_health; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ai_provider_health ENABLE ROW LEVEL SECURITY;

--
-- Name: ai_usage_logs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ai_usage_logs ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_quick_automation_templates anyone_can_read_templates; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY anyone_can_read_templates ON public.instagram_quick_automation_templates FOR SELECT USING (true);


--
-- Name: auto_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.auto_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: birthday_configs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.birthday_configs ENABLE ROW LEVEL SECURITY;

--
-- Name: birthday_executions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.birthday_executions ENABLE ROW LEVEL SECURITY;

--
-- Name: bling_code_mappings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bling_code_mappings ENABLE ROW LEVEL SECURITY;

--
-- Name: bling_code_mappings bling_code_mappings_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bling_code_mappings_delete ON public.bling_code_mappings FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_code_mappings bling_code_mappings_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bling_code_mappings_insert ON public.bling_code_mappings FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_code_mappings bling_code_mappings_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bling_code_mappings_select ON public.bling_code_mappings FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_code_mappings bling_code_mappings_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bling_code_mappings_update ON public.bling_code_mappings FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: bling_connections; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bling_connections ENABLE ROW LEVEL SECURITY;

--
-- Name: bling_customers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bling_customers ENABLE ROW LEVEL SECURITY;

--
-- Name: bling_formas_pagamento; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bling_formas_pagamento ENABLE ROW LEVEL SECURITY;

--
-- Name: bling_formas_pagamento bling_formas_pagamento_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bling_formas_pagamento_select ON public.bling_formas_pagamento FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: bling_order_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bling_order_items ENABLE ROW LEVEL SECURITY;

--
-- Name: bling_orders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bling_orders ENABLE ROW LEVEL SECURITY;

--
-- Name: bling_products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bling_products ENABLE ROW LEVEL SECURITY;

--
-- Name: bling_situacoes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bling_situacoes ENABLE ROW LEVEL SECURITY;

--
-- Name: bling_situacoes bling_situacoes_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY bling_situacoes_select ON public.bling_situacoes FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: bling_sync_jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bling_sync_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: bling_sync_logs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bling_sync_logs ENABLE ROW LEVEL SECURITY;

--
-- Name: bling_webhook_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bling_webhook_events ENABLE ROW LEVEL SECURITY;

--
-- Name: bulk_campaigns; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.bulk_campaigns ENABLE ROW LEVEL SECURITY;

--
-- Name: business_hours; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.business_hours ENABLE ROW LEVEL SECURITY;

--
-- Name: campaign_contacts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.campaign_contacts ENABLE ROW LEVEL SECURITY;

--
-- Name: cashback_balances; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.cashback_balances ENABLE ROW LEVEL SECURITY;

--
-- Name: cashback_configs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.cashback_configs ENABLE ROW LEVEL SECURITY;

--
-- Name: cashback_credits; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.cashback_credits ENABLE ROW LEVEL SECURITY;

--
-- Name: cashback_exclusions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.cashback_exclusions ENABLE ROW LEVEL SECURITY;

--
-- Name: cashback_executions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.cashback_executions ENABLE ROW LEVEL SECURITY;

--
-- Name: cashback_reminders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.cashback_reminders ENABLE ROW LEVEL SECURITY;

--
-- Name: chatbot_flow_edges; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chatbot_flow_edges ENABLE ROW LEVEL SECURITY;

--
-- Name: chatbot_flow_edges chatbot_flow_edges_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chatbot_flow_edges_all ON public.chatbot_flow_edges TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flow_edges chatbot_flow_edges_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chatbot_flow_edges_del ON public.chatbot_flow_edges FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flow_edges chatbot_flow_edges_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chatbot_flow_edges_ins ON public.chatbot_flow_edges FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flow_edges chatbot_flow_edges_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chatbot_flow_edges_upd ON public.chatbot_flow_edges FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flow_nodes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chatbot_flow_nodes ENABLE ROW LEVEL SECURITY;

--
-- Name: chatbot_flow_nodes chatbot_flow_nodes_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chatbot_flow_nodes_all ON public.chatbot_flow_nodes TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flow_nodes chatbot_flow_nodes_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chatbot_flow_nodes_del ON public.chatbot_flow_nodes FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flow_nodes chatbot_flow_nodes_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chatbot_flow_nodes_ins ON public.chatbot_flow_nodes FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flow_nodes chatbot_flow_nodes_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chatbot_flow_nodes_upd ON public.chatbot_flow_nodes FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flow_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chatbot_flow_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: chatbot_flows; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chatbot_flows ENABLE ROW LEVEL SECURITY;

--
-- Name: chatbot_flows chatbot_flows_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chatbot_flows_all ON public.chatbot_flows TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flows chatbot_flows_del; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chatbot_flows_del ON public.chatbot_flows FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flows chatbot_flows_ins; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chatbot_flows_ins ON public.chatbot_flows FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flows chatbot_flows_upd; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY chatbot_flows_upd ON public.chatbot_flows FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: churn_campaign_configs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.churn_campaign_configs ENABLE ROW LEVEL SECURITY;

--
-- Name: churn_campaign_triggers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.churn_campaign_triggers ENABLE ROW LEVEL SECURITY;

--
-- Name: churn_campaign_configs churn_configs_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY churn_configs_tenant ON public.churn_campaign_configs TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: churn_campaign_configs churn_configs_tenant_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY churn_configs_tenant_insert ON public.churn_campaign_configs FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: churn_campaign_configs churn_configs_tenant_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY churn_configs_tenant_update ON public.churn_campaign_configs FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: churn_campaign_triggers churn_triggers_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY churn_triggers_tenant ON public.churn_campaign_triggers TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: circuit_breaker_state; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.circuit_breaker_state ENABLE ROW LEVEL SECURITY;

--
-- Name: contact_blocks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.contact_blocks ENABLE ROW LEVEL SECURITY;

--
-- Name: contact_custom_field_values; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.contact_custom_field_values ENABLE ROW LEVEL SECURITY;

--
-- Name: contact_custom_fields; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.contact_custom_fields ENABLE ROW LEVEL SECURITY;

--
-- Name: contact_merges; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.contact_merges ENABLE ROW LEVEL SECURITY;

--
-- Name: contact_policies; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.contact_policies ENABLE ROW LEVEL SECURITY;

--
-- Name: contacts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY;

--
-- Name: conversation_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.conversation_events ENABLE ROW LEVEL SECURITY;

--
-- Name: conversation_tags; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.conversation_tags ENABLE ROW LEVEL SECURITY;

--
-- Name: conversations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;

--
-- Name: crm_segments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.crm_segments ENABLE ROW LEVEL SECURITY;

--
-- Name: customer_rfm_category_snapshots; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.customer_rfm_category_snapshots ENABLE ROW LEVEL SECURITY;

--
-- Name: customer_rfm_profit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.customer_rfm_profit ENABLE ROW LEVEL SECURITY;

--
-- Name: customer_rfm_snapshots; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.customer_rfm_snapshots ENABLE ROW LEVEL SECURITY;

--
-- Name: customer_tags; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.customer_tags ENABLE ROW LEVEL SECURITY;

--
-- Name: customer_tags customer_tags_tenant_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY customer_tags_tenant_all ON public.customer_tags TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: customer_touches; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.customer_touches ENABLE ROW LEVEL SECURITY;

--
-- Name: dead_letter_queue; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.dead_letter_queue ENABLE ROW LEVEL SECURITY;

--
-- Name: domain_event_deliveries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.domain_event_deliveries ENABLE ROW LEVEL SECURITY;

--
-- Name: domain_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.domain_events ENABLE ROW LEVEL SECURITY;

--
-- Name: email_campaign_conversions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_campaign_conversions ENABLE ROW LEVEL SECURITY;

--
-- Name: email_campaign_coupons; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_campaign_coupons ENABLE ROW LEVEL SECURITY;

--
-- Name: email_campaign_coupons email_campaign_coupons_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_campaign_coupons_select ON public.email_campaign_coupons FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_campaign_logs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_campaign_logs ENABLE ROW LEVEL SECURITY;

--
-- Name: email_campaigns; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_campaigns ENABLE ROW LEVEL SECURITY;

--
-- Name: email_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_events ENABLE ROW LEVEL SECURITY;

--
-- Name: email_integration_senders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_integration_senders ENABLE ROW LEVEL SECURITY;

--
-- Name: email_integrations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_integrations ENABLE ROW LEVEL SECURITY;

--
-- Name: email_send_queue; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_send_queue ENABLE ROW LEVEL SECURITY;

--
-- Name: email_suppression_list; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_suppression_list ENABLE ROW LEVEL SECURITY;

--
-- Name: email_templates; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_templates ENABLE ROW LEVEL SECURITY;

--
-- Name: email_unsubscribe_tokens; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.email_unsubscribe_tokens ENABLE ROW LEVEL SECURITY;

--
-- Name: email_unsubscribe_tokens email_unsubscribe_tokens_tenant_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_unsubscribe_tokens_tenant_insert ON public.email_unsubscribe_tokens FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_unsubscribe_tokens email_unsubscribe_tokens_tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_unsubscribe_tokens_tenant_select ON public.email_unsubscribe_tokens FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: email_unsubscribe_tokens email_unsubscribe_tokens_tenant_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY email_unsubscribe_tokens_tenant_update ON public.email_unsubscribe_tokens FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: function_metrics; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.function_metrics ENABLE ROW LEVEL SECURITY;

--
-- Name: ga4_order_sources; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.ga4_order_sources ENABLE ROW LEVEL SECURITY;

--
-- Name: generated_coupons; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.generated_coupons ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_account_budget; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_account_budget ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_accounts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_accounts ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_action_outcomes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_action_outcomes ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_ad_groups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_ad_groups ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_ads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_ads ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_asset_group_assets; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_asset_group_assets ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_asset_groups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_asset_groups ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_audit_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_audit_log ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_bidding_strategies; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_bidding_strategies ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_campaign_conversions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_campaign_conversions ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_campaign_daily; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_campaign_daily ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_campaign_targets; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_campaign_targets ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_campaigns; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_campaigns ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_changes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_changes ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_conversion_actions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_conversion_actions ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_conversion_goals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_conversion_goals ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_conversion_monthly; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_conversion_monthly ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_demographics; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_demographics ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_device_monthly; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_device_monthly ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_geo_stats; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_geo_stats ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_google_recommendations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_google_recommendations ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_hour_stats; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_hour_stats ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_impression_share; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_impression_share ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_keywords; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_keywords ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_landing_pages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_landing_pages ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_negatives; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_negatives ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_offline_conversions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_offline_conversions ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_products ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_recommendations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_recommendations ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_search_terms; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_search_terms ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_unit_economics; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_unit_economics ENABLE ROW LEVEL SECURITY;

--
-- Name: google_ads_user_lists; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.google_ads_user_lists ENABLE ROW LEVEL SECURITY;

--
-- Name: inbox_routing_rules; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inbox_routing_rules ENABLE ROW LEVEL SECURITY;

--
-- Name: inboxes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.inboxes ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_ad_welcome_flows; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_ad_welcome_flows ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_ai_flow_drafts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_ai_flow_drafts ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_blocked_users; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_blocked_users ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_channel_capabilities; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_channel_capabilities ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_channel_insights; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_channel_insights ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_channels; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_channels ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_comment_queue; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_comment_queue ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_comment_replies_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_comment_replies_log ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_contact_pauses; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_contact_pauses ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_contact_tags; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_contact_tags ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_contacts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_contacts ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_content; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_content ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_cta_link_clicks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_cta_link_clicks ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_cta_links; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_cta_links ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_data_collection_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_data_collection_events ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_deep_links; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_deep_links ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_event_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_event_log ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_experimental_executions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_experimental_executions ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_feature_flags; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_feature_flags ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_flow_edges; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_flow_edges ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_flow_nodes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_flow_nodes ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_flow_run_steps; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_flow_run_steps ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_flow_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_flow_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_flow_versions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_flow_versions ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_flows; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_flows ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_follow_dm_configs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_follow_dm_configs ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_ice_breakers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_ice_breakers ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_media_insights; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_media_insights ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_media_watchlist; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_media_watchlist ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_metrics_daily; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_metrics_daily ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_outbox; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_outbox ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_persistent_menu_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_persistent_menu_items ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_quick_automation_installs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_quick_automation_installs ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_quick_automation_templates; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_quick_automation_templates ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_share_dm_configs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_share_dm_configs ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_tags; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_tags ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_term_blacklist; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_term_blacklist ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_threads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_threads ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_trigger_rules; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_trigger_rules ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_webhook_deliveries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.instagram_webhook_deliveries ENABLE ROW LEVEL SECURITY;

--
-- Name: integrations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.integrations ENABLE ROW LEVEL SECURITY;

--
-- Name: kanban_columns; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.kanban_columns ENABLE ROW LEVEL SECURITY;

--
-- Name: leads; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;

--
-- Name: li_abandonment_campaigns; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_abandonment_campaigns ENABLE ROW LEVEL SECURITY;

--
-- Name: li_customers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_customers ENABLE ROW LEVEL SECURITY;

--
-- Name: li_customers li_customers_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY li_customers_delete ON public.li_customers FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_customers li_customers_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY li_customers_select ON public.li_customers FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_grade_variations; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_grade_variations ENABLE ROW LEVEL SECURITY;

--
-- Name: li_grade_variations li_grade_variations_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY li_grade_variations_select ON public.li_grade_variations FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: li_group_job_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_group_job_items ENABLE ROW LEVEL SECURITY;

--
-- Name: li_group_jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_group_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: li_marketing_outbox; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_marketing_outbox ENABLE ROW LEVEL SECURITY;

--
-- Name: li_marketing_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_marketing_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: li_native_toggle_log; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_native_toggle_log ENABLE ROW LEVEL SECURITY;

--
-- Name: li_newsletter_scan_state; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_newsletter_scan_state ENABLE ROW LEVEL SECURITY;

--
-- Name: li_newsletter_subscribers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_newsletter_subscribers ENABLE ROW LEVEL SECURITY;

--
-- Name: li_order_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_order_items ENABLE ROW LEVEL SECURITY;

--
-- Name: li_order_items li_order_items_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY li_order_items_delete ON public.li_order_items FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_order_items li_order_items_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY li_order_items_select ON public.li_order_items FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_orders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_orders ENABLE ROW LEVEL SECURITY;

--
-- Name: li_orders li_orders_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY li_orders_delete ON public.li_orders FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_orders li_orders_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY li_orders_select ON public.li_orders FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_products ENABLE ROW LEVEL SECURITY;

--
-- Name: li_products li_products_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY li_products_delete ON public.li_products FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_products li_products_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY li_products_select ON public.li_products FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_sync_state; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_sync_state ENABLE ROW LEVEL SECURITY;

--
-- Name: li_sync_state li_sync_state_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY li_sync_state_all ON public.li_sync_state TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_sync_state li_sync_state_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY li_sync_state_select ON public.li_sync_state FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: li_waitlist_snapshots; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_waitlist_snapshots ENABLE ROW LEVEL SECURITY;

--
-- Name: li_webhook_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.li_webhook_events ENABLE ROW LEVEL SECURITY;

--
-- Name: li_webhook_events li_webhook_events_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY li_webhook_events_select ON public.li_webhook_events FOR SELECT TO authenticated USING ((tenant_id IN ( SELECT team_members.tenant_id
   FROM public.team_members
  WHERE (team_members.user_id = ( SELECT auth.uid() AS uid)))));


--
-- Name: loyalty_points; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.loyalty_points ENABLE ROW LEVEL SECURITY;

--
-- Name: loyalty_points loyalty_points_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY loyalty_points_tenant ON public.loyalty_points TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: loyalty_points loyalty_points_tenant_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY loyalty_points_tenant_insert ON public.loyalty_points FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: loyalty_programs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.loyalty_programs ENABLE ROW LEVEL SECURITY;

--
-- Name: loyalty_programs loyalty_programs_tenant; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY loyalty_programs_tenant ON public.loyalty_programs TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: loyalty_programs loyalty_programs_tenant_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY loyalty_programs_tenant_insert ON public.loyalty_programs FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: loyalty_programs loyalty_programs_tenant_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY loyalty_programs_tenant_update ON public.loyalty_programs FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: me_auto_sync_configs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.me_auto_sync_configs ENABLE ROW LEVEL SECURITY;

--
-- Name: me_shipments; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.me_shipments ENABLE ROW LEVEL SECURITY;

--
-- Name: me_sync_jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.me_sync_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: melhor_envio_tokens; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.melhor_envio_tokens ENABLE ROW LEVEL SECURITY;

--
-- Name: member_permissions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.member_permissions ENABLE ROW LEVEL SECURITY;

--
-- Name: message_queue; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.message_queue ENABLE ROW LEVEL SECURITY;

--
-- Name: messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

--
-- Name: notification_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notification_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: nuvemshop_connections; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.nuvemshop_connections ENABLE ROW LEVEL SECURITY;

--
-- Name: nuvemshop_connections nuvemshop_connections_tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nuvemshop_connections_tenant_isolation ON public.nuvemshop_connections TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: nuvemshop_customers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.nuvemshop_customers ENABLE ROW LEVEL SECURITY;

--
-- Name: nuvemshop_customers nuvemshop_customers_tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nuvemshop_customers_tenant_isolation ON public.nuvemshop_customers TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: nuvemshop_lgpd_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.nuvemshop_lgpd_events ENABLE ROW LEVEL SECURITY;

--
-- Name: nuvemshop_lgpd_events nuvemshop_lgpd_events_tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nuvemshop_lgpd_events_tenant_isolation ON public.nuvemshop_lgpd_events TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: nuvemshop_order_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.nuvemshop_order_items ENABLE ROW LEVEL SECURITY;

--
-- Name: nuvemshop_order_items nuvemshop_order_items_tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nuvemshop_order_items_tenant_isolation ON public.nuvemshop_order_items TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: nuvemshop_orders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.nuvemshop_orders ENABLE ROW LEVEL SECURITY;

--
-- Name: nuvemshop_orders nuvemshop_orders_tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nuvemshop_orders_tenant_isolation ON public.nuvemshop_orders TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: nuvemshop_products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.nuvemshop_products ENABLE ROW LEVEL SECURITY;

--
-- Name: nuvemshop_products nuvemshop_products_tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nuvemshop_products_tenant_isolation ON public.nuvemshop_products TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: nuvemshop_sync_state; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.nuvemshop_sync_state ENABLE ROW LEVEL SECURITY;

--
-- Name: nuvemshop_sync_state nuvemshop_sync_state_tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nuvemshop_sync_state_tenant_isolation ON public.nuvemshop_sync_state TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: nuvemshop_webhook_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.nuvemshop_webhook_events ENABLE ROW LEVEL SECURITY;

--
-- Name: nuvemshop_webhook_events nuvemshop_webhook_events_tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY nuvemshop_webhook_events_tenant_isolation ON public.nuvemshop_webhook_events TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: oauth_states; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.oauth_states ENABLE ROW LEVEL SECURITY;

--
-- Name: order_notification_configs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.order_notification_configs ENABLE ROW LEVEL SECURITY;

--
-- Name: order_notification_executions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.order_notification_executions ENABLE ROW LEVEL SECURITY;

--
-- Name: order_notification_status_rules; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.order_notification_status_rules ENABLE ROW LEVEL SECURITY;

--
-- Name: outbound_queue; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.outbound_queue ENABLE ROW LEVEL SECURITY;

--
-- Name: presale_pages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.presale_pages ENABLE ROW LEVEL SECURITY;

--
-- Name: presale_pages presale_pages_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY presale_pages_select ON public.presale_pages FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: presale_signups; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.presale_signups ENABLE ROW LEVEL SECURITY;

--
-- Name: presale_signups presale_signups_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY presale_signups_select ON public.presale_signups FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: profit_fixed_costs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profit_fixed_costs ENABLE ROW LEVEL SECURITY;

--
-- Name: profit_payment_fees; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profit_payment_fees ENABLE ROW LEVEL SECURITY;

--
-- Name: profit_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profit_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: profit_shipping_costs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.profit_shipping_costs ENABLE ROW LEVEL SECURITY;

--
-- Name: public_rate_limits; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.public_rate_limits ENABLE ROW LEVEL SECURITY;

--
-- Name: push_outbox; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.push_outbox ENABLE ROW LEVEL SECURITY;

--
-- Name: push_subscriptions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

--
-- Name: quick_replies; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.quick_replies ENABLE ROW LEVEL SECURITY;

--
-- Name: reactivation_configs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.reactivation_configs ENABLE ROW LEVEL SECURITY;

--
-- Name: reactivation_cycle_steps; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.reactivation_cycle_steps ENABLE ROW LEVEL SECURITY;

--
-- Name: reactivation_executions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.reactivation_executions ENABLE ROW LEVEL SECURITY;

--
-- Name: receptionist_configs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.receptionist_configs ENABLE ROW LEVEL SECURITY;

--
-- Name: rfm_alerts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rfm_alerts ENABLE ROW LEVEL SECURITY;

--
-- Name: rfm_audience_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rfm_audience_members ENABLE ROW LEVEL SECURITY;

--
-- Name: rfm_audiences; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rfm_audiences ENABLE ROW LEVEL SECURITY;

--
-- Name: rfm_history_daily; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rfm_history_daily ENABLE ROW LEVEL SECURITY;

--
-- Name: rfm_history_daily rfm_history_daily_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY rfm_history_daily_select ON public.rfm_history_daily FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: rfm_history_daily rfm_history_daily_service; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY rfm_history_daily_service ON public.rfm_history_daily TO service_role USING (true) WITH CHECK (true);


--
-- Name: customer_rfm_profit rfm_profit_admin_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY rfm_profit_admin_select ON public.customer_rfm_profit FOR SELECT TO authenticated USING (((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)) AND ( SELECT public.is_tenant_admin(( SELECT auth.uid() AS uid), public.get_user_tenant_id(( SELECT auth.uid() AS uid))) AS is_tenant_admin)));


--
-- Name: customer_rfm_profit rfm_profit_service; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY rfm_profit_service ON public.customer_rfm_profit TO service_role USING (true) WITH CHECK (true);


--
-- Name: rfm_segment_changes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rfm_segment_changes ENABLE ROW LEVEL SECURITY;

--
-- Name: rfm_segment_changes rfm_segment_changes_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY rfm_segment_changes_select ON public.rfm_segment_changes FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: rfm_segment_changes rfm_segment_changes_service; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY rfm_segment_changes_service ON public.rfm_segment_changes TO service_role USING (true) WITH CHECK (true);


--
-- Name: rfm_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.rfm_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: rfm_settings rfm_settings_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY rfm_settings_select ON public.rfm_settings FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: rfm_settings rfm_settings_service; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY rfm_settings_service ON public.rfm_settings TO service_role USING (true) WITH CHECK (true);


--
-- Name: customer_rfm_snapshots service_rfm_snapshots_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY service_rfm_snapshots_all ON public.customer_rfm_snapshots TO service_role USING (true) WITH CHECK (true);


--
-- Name: instagram_contact_pauses service_role_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY service_role_all ON public.instagram_contact_pauses TO service_role USING (true);


--
-- Name: instagram_contact_tags service_role_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY service_role_all ON public.instagram_contact_tags TO service_role USING (true);


--
-- Name: instagram_flow_edges service_role_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY service_role_all ON public.instagram_flow_edges TO service_role USING (true);


--
-- Name: instagram_flow_nodes service_role_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY service_role_all ON public.instagram_flow_nodes TO service_role USING (true);


--
-- Name: instagram_flow_run_steps service_role_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY service_role_all ON public.instagram_flow_run_steps TO service_role USING (true);


--
-- Name: instagram_flow_runs service_role_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY service_role_all ON public.instagram_flow_runs TO service_role USING (true);


--
-- Name: instagram_flow_versions service_role_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY service_role_all ON public.instagram_flow_versions TO service_role USING (true);


--
-- Name: instagram_flows service_role_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY service_role_all ON public.instagram_flows TO service_role USING (true);


--
-- Name: instagram_tags service_role_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY service_role_all ON public.instagram_tags TO service_role USING (true);


--
-- Name: instagram_trigger_rules service_role_all; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY service_role_all ON public.instagram_trigger_rules TO service_role USING (true);


--
-- Name: shipping_label_prints; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.shipping_label_prints ENABLE ROW LEVEL SECURITY;

--
-- Name: short_links; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.short_links ENABLE ROW LEVEL SECURITY;

--
-- Name: short_links short_links_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY short_links_select ON public.short_links FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: short_links short_links_service; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY short_links_service ON public.short_links TO service_role USING (true) WITH CHECK (true);


--
-- Name: tags; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.tags ENABLE ROW LEVEL SECURITY;

--
-- Name: team_invites; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.team_invites ENABLE ROW LEVEL SECURITY;

--
-- Name: team_members; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;

--
-- Name: whatsapp_health_alerts tenant reads own whatsapp health alerts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY "tenant reads own whatsapp health alerts" ON public.whatsapp_health_alerts FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(( SELECT auth.uid() AS uid)) AS get_user_tenant_id)));


--
-- Name: tenant_ai_credentials; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.tenant_ai_credentials ENABLE ROW LEVEL SECURITY;

--
-- Name: tenant_api_keys; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.tenant_api_keys ENABLE ROW LEVEL SECURITY;

--
-- Name: tenant_business_profiles; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.tenant_business_profiles ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_ad_welcome_flows tenant_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_delete ON public.instagram_ad_welcome_flows FOR DELETE TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_deep_links tenant_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_delete ON public.instagram_deep_links FOR DELETE TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_media_watchlist tenant_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_delete ON public.instagram_media_watchlist FOR DELETE TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_share_dm_configs tenant_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_delete ON public.instagram_share_dm_configs FOR DELETE TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_ad_welcome_flows tenant_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_insert ON public.instagram_ad_welcome_flows FOR INSERT TO authenticated WITH CHECK ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_content tenant_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_insert ON public.instagram_content FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_feature_flags tenant_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_insert ON public.instagram_feature_flags FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_follow_dm_configs tenant_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_insert ON public.instagram_follow_dm_configs FOR INSERT TO authenticated WITH CHECK ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_media_watchlist tenant_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_insert ON public.instagram_media_watchlist FOR INSERT TO authenticated WITH CHECK ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_share_dm_configs tenant_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_insert ON public.instagram_share_dm_configs FOR INSERT TO authenticated WITH CHECK ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_ad_welcome_flows tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_ad_welcome_flows TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_comment_replies_log tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_comment_replies_log TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_contact_pauses tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_contact_pauses TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_contact_tags tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_contact_tags TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_deep_links tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_deep_links TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_flow_edges tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_flow_edges TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_flow_nodes tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_flow_nodes TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_flow_run_steps tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_flow_run_steps TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_flow_runs tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_flow_runs TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_flow_versions tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_flow_versions TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_flows tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_flows TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_ice_breakers tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_ice_breakers TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_media_watchlist tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_media_watchlist TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_persistent_menu_items tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_persistent_menu_items TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_tags tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_tags TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_trigger_rules tenant_isolation; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation ON public.instagram_trigger_rules TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_ai_flow_drafts tenant_isolation_ai_drafts; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation_ai_drafts ON public.instagram_ai_flow_drafts TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_cta_link_clicks tenant_isolation_cta_clicks; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation_cta_clicks ON public.instagram_cta_link_clicks TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_cta_links tenant_isolation_cta_links; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation_cta_links ON public.instagram_cta_links TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_data_collection_events tenant_isolation_data_events; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation_data_events ON public.instagram_data_collection_events TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flow_sessions tenant_isolation_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation_delete ON public.chatbot_flow_sessions FOR DELETE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flow_sessions tenant_isolation_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation_insert ON public.chatbot_flow_sessions FOR INSERT TO authenticated WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_quick_automation_installs tenant_isolation_installs; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation_installs ON public.instagram_quick_automation_installs TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flow_sessions tenant_isolation_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation_select ON public.chatbot_flow_sessions FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: chatbot_flow_sessions tenant_isolation_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_isolation_update ON public.chatbot_flow_sessions FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id))) WITH CHECK ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: tenant_knowledge_docs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.tenant_knowledge_docs ENABLE ROW LEVEL SECURITY;

--
-- Name: customer_rfm_snapshots tenant_rfm_snapshots_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_rfm_snapshots_select ON public.customer_rfm_snapshots FOR SELECT TO authenticated USING ((integration_id IN ( SELECT integrations.id
   FROM public.integrations
  WHERE (integrations.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_ad_welcome_flows tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_ad_welcome_flows FOR SELECT TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_channel_capabilities tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_channel_capabilities FOR SELECT TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_channels tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_channels FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_comment_queue tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_comment_queue FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_comment_replies_log tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_comment_replies_log FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_contacts tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_contacts FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_content tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_content FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_cta_link_clicks tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_cta_link_clicks FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_cta_links tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_cta_links FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_deep_links tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_deep_links FOR SELECT TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_event_log tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_event_log FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_experimental_executions tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_experimental_executions FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_feature_flags tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_feature_flags FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_flow_runs tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_flow_runs FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_flow_versions tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_flow_versions FOR SELECT TO authenticated USING ((flow_id IN ( SELECT instagram_flows.id
   FROM public.instagram_flows
  WHERE (instagram_flows.channel_id IN ( SELECT instagram_channels.id
           FROM public.instagram_channels
          WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))))));


--
-- Name: instagram_flows tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_flows FOR SELECT TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_follow_dm_configs tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_follow_dm_configs FOR SELECT TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_ice_breakers tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_ice_breakers FOR SELECT TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_media_watchlist tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_media_watchlist FOR SELECT TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_messages tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_messages FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_metrics_daily tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_metrics_daily FOR SELECT TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_outbox tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_outbox FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_persistent_menu_items tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_persistent_menu_items FOR SELECT TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_share_dm_configs tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_share_dm_configs FOR SELECT TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_threads tenant_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_select ON public.instagram_threads FOR SELECT TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: tenant_tokens; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.tenant_tokens ENABLE ROW LEVEL SECURITY;

--
-- Name: instagram_ad_welcome_flows tenant_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_update ON public.instagram_ad_welcome_flows FOR UPDATE TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_content tenant_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_update ON public.instagram_content FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_feature_flags tenant_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_update ON public.instagram_feature_flags FOR UPDATE TO authenticated USING ((tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)));


--
-- Name: instagram_follow_dm_configs tenant_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_update ON public.instagram_follow_dm_configs FOR UPDATE TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_media_watchlist tenant_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_update ON public.instagram_media_watchlist FOR UPDATE TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: instagram_share_dm_configs tenant_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY tenant_update ON public.instagram_share_dm_configs FOR UPDATE TO authenticated USING ((channel_id IN ( SELECT instagram_channels.id
   FROM public.instagram_channels
  WHERE (instagram_channels.tenant_id = ( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)))));


--
-- Name: tenant_webhooks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.tenant_webhooks ENABLE ROW LEVEL SECURITY;

--
-- Name: tenant_whitelabel; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.tenant_whitelabel ENABLE ROW LEVEL SECURITY;

--
-- Name: tenants; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;

--
-- Name: token_plans; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.token_plans ENABLE ROW LEVEL SECURITY;

--
-- Name: token_transactions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.token_transactions ENABLE ROW LEVEL SECURITY;

--
-- Name: webhook_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;

--
-- Name: whatsapp_channels; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.whatsapp_channels ENABLE ROW LEVEL SECURITY;

--
-- Name: whatsapp_health_alerts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.whatsapp_health_alerts ENABLE ROW LEVEL SECURITY;

--
-- Name: whatsapp_send_pace; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.whatsapp_send_pace ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--

\unrestrict kWuNlSaKlJsx87Eh7dBgxURd6ltchY1VWrAr2tnfNcb2B0c5njHqqzomuQiZZ7K

