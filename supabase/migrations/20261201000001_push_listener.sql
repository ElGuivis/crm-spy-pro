-- Aviso no celular em segundos (01/12/2026).
-- Antes: o gatilho da fila push_outbox chamava o push-dispatch pelo pg_net, cuja fila é a mesma dos crons e roda em
-- lote (o lote espera o pedido mais lento; há crons com prazo de 90 s): o aviso levava ~30–60 s para sair.
-- Agora: o gatilho faz NOTIFY no canal "push_outbox" e um ouvinte dedicado na VPS (scripts/push-listener, container
-- spypro-push-listener) chama o push-dispatch na hora. O cron push-dispatch (1 min, pelo pg_net) continua como rede de
-- segurança: ouvinte fora do ar, retentativas e avisos com espera (not_before no futuro, ex.: pedido do Bling).

-- 1) Papel do ouvinte: só conecta para LISTEN/NOTIFY (não precisa de nenhum privilégio em tabela ou função).
--    Nasce sem login; o install.sh do ouvinte liga o login com a senha (só o verificador SCRAM vai ao banco).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'push_listener') THEN
    CREATE ROLE push_listener NOLOGIN NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION CONNECTION LIMIT 4;
  END IF;
END
$$;
ALTER ROLE push_listener SET statement_timeout = '5s';
ALTER ROLE push_listener SET idle_in_transaction_session_timeout = '10s';

-- 2) Gatilho da fila: NOTIFY em vez de pg_net (o NOTIFY só é entregue no COMMIT, com o aviso já visível)
CREATE OR REPLACE FUNCTION public.push_outbox_kick()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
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

REVOKE ALL ON FUNCTION public.push_outbox_kick() FROM PUBLIC, anon, authenticated;
