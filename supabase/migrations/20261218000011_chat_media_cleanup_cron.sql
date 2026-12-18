-- Limpeza diária do bucket chat-media: anexos de saída (/out/) com mais de 24 h que nunca viraram mensagem
-- (upload cancelado ou envio recusado antes de gravar). Regra e função: supabase/functions/chat-media-cleanup.
-- 06:20 UTC = 03:20 em Brasília (antes do backup das 03:30, sem competir com os crons da manhã).
SELECT cron.unschedule('chat-media-cleanup') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'chat-media-cleanup');
SELECT cron.schedule('chat-media-cleanup', '20 6 * * *', $cron$
  SELECT net.http_post(
    url := public.functions_base_url() || '/functions/v1/chat-media-cleanup',
    headers := public.get_internal_headers(),
    body := '{}'::jsonb,
    timeout_milliseconds := 90000
  )
$cron$);
