import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
type ServiceClient = SupabaseClient;
import { requireInternalAuth } from "../_shared/auth-guard.ts";
import { getCorrelationId, createLogger } from "../_shared/correlation.ts";
import { isCircuitClosed, recordSuccess, recordFailure } from "../_shared/circuit-breaker.ts";
import { sendToDeadLetter } from "../_shared/dead-letter.ts";
import { recordMetrics, startTimer } from "../_shared/metrics.ts";
import { publicCorsHeaders as corsHeaders } from "../_shared/cors.ts";
import { isAmbiguousSendError, isPermanentRecipientError } from "../_shared/outbound-errors.ts";
import { refundMessageToken } from "../_shared/token-refund.ts";
import { evolutionMediaBody, metaMediaBody, queuedMediaOf } from "../_shared/chat-attachment.ts";

const MAX_ATTEMPTS = 5;
/** Link assinado do anexo: a Evolution/Meta baixa o arquivo na hora do envio. */
const MEDIA_LINK_SECONDS = 15 * 60;

/** Linha da fila com o canal embutido (whatsapp_channels: um por item, não lista). */
type OutboundChannel = { id: string; provider: string; provider_account_id: string | null; access_token: string | null };
type OutboundItem = {
  id: string; to_phone_e164: string; payload_json: Record<string, unknown> | null; status: string;
  attempts: number | null; message_id: string | null; tenant_id: string; channel: OutboundChannel | null;
};
/** Resposta do provedor: Evolution devolve key.id; Meta devolve messages[0].id. */
type SendResult = Record<string, unknown> & { key?: { id?: string }; messageId?: string; messages?: { id?: string }[] };
const FUNCTION_NAME = "process-outbound-queue";
/** Não começa item novo depois disto (a chamada tem ~150 s e uma mídia pode levar 90 s). */
const TIME_BUDGET_MS = 55_000;

function formatPhoneNumber(phone: string): string {
  let cleaned = phone.replace(/\D/g, '');
  if (cleaned.startsWith('0')) cleaned = cleaned.substring(1);
  if (!cleaned.startsWith('55') && cleaned.length <= 11) cleaned = '55' + cleaned;
  return cleaned;
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const correlationId = getCorrelationId(req);
  const log = createLogger(FUNCTION_NAME, correlationId);
  const elapsed = startTimer();

  try {
    requireInternalAuth(req);
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const evolutionApiUrl = Deno.env.get('EVOLUTION_API_URL');
    const evolutionApiKey = Deno.env.get('EVOLUTION_API_KEY');

    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Reivindica os itens numa instrucao so (FOR UPDATE SKIP LOCKED): ciclos sobrepostos nao enviam o mesmo item.
    const { data: claimed, error: claimError } = await supabase.rpc('claim_outbound_queue', { p_limit: 20 });
    const claimedIds = ((claimed ?? []) as Array<{ id: string }>).map((r) => r.id);
    const { data: items, error: fetchError } = claimError || !claimedIds.length
      ? { data: [], error: claimError }
      : await supabase
        .from('outbound_queue')
        .select('id, to_phone_e164, payload_json, status, attempts, message_id, tenant_id, channel:whatsapp_channels(id, provider, provider_account_id, access_token)')
        .in('id', claimedIds)
        .order('created_at', { ascending: true });

    if (fetchError) {
      log.error("Error fetching queue", { error: fetchError.message });
      return new Response(JSON.stringify({ error: fetchError.message }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    if (!items || items.length === 0) {
      return new Response(JSON.stringify({ processed: 0 }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    log.info(`Processing ${items.length} outbound queue items`);

    let processed = 0;
    let failed = 0;
    let dead = 0;

    const queue = items as unknown as OutboundItem[];
    for (const [index, item] of queue.entries()) {
      // mídia leva até 90 s cada: perto do limite da chamada, devolve o resto à fila em vez de morrer no meio
      // (item preso em 'processing' só volta depois de 10 min e pode sair repetido)
      if (elapsed() > TIME_BUDGET_MS) {
        const rest = queue.slice(index).map((q) => q.id);
        await supabase.from('outbound_queue').update({ status: 'pending', locked_at: null })
          .in('id', rest).eq('status', 'processing');
        log.warn(`Tempo da chamada acabando: ${rest.length} itens voltaram para a fila`);
        break;
      }
      try {
        const channel = item.channel;
        if (!channel) throw new Error('Channel not found');

        const providerName = channel.provider;
        const tenantId = item.tenant_id;

        // Circuit breaker check
        const circuitConfig = { provider: providerName, tenantId };
        const circuitOk = await isCircuitClosed(circuitConfig);
        if (!circuitOk) {
          log.warn("Circuit open, skipping", { provider: providerName, itemId: item.id });
          // Put back to pending with delay
          await supabase.from('outbound_queue').update({
            status: 'failed',
            next_retry_at: new Date(Date.now() + 30000).toISOString(),
            last_error: 'Circuit breaker open',
          }).eq('id', item.id);
          failed++;
          continue;
        }

        const payload = item.payload_json as { text?: string; content?: string; quoted_message_id?: string; metadata?: Record<string, unknown>; media?: unknown };
        let sendResult: SendResult;
        // Anexo do atendente: link assinado do bucket privado (o provedor baixa o arquivo por ele)
        const media = queuedMediaOf(payload.media);
        let mediaUrl = '';
        if (media) {
          const signed = await supabase.storage.from('chat-media').createSignedUrl(media.path, MEDIA_LINK_SECONDS);
          if (signed.error || !signed.data?.signedUrl) throw new Error(`Anexo não encontrado no armazenamento: ${signed.error?.message ?? 'sem link'}`);
          mediaUrl = signed.data.signedUrl;
        }
        const caption = payload.text || payload.content || '';

        if (providerName === 'evolution') {
          if (!evolutionApiUrl || !evolutionApiKey) throw new Error('Evolution API not configured');
          const instanceName = channel.provider_account_id;
          if (!instanceName) throw new Error('No instance name for channel');

          const baseUrl = evolutionApiUrl.replace(/\/$/, '');
          const toPhone = item.to_phone_e164;
          const isLid = toPhone.includes('@lid');

          const number = isLid ? toPhone : formatPhoneNumber(toPhone);
          const body: Record<string, unknown> = media
            ? evolutionMediaBody(number, media, mediaUrl, caption)
            : { number, text: payload.text || payload.content };

          if (isLid && payload.quoted_message_id && !media) {
            body.quoted = {
              key: { remoteJid: toPhone.includes('@') ? toPhone : `${toPhone}@lid`, id: payload.quoted_message_id },
              message: { conversation: "" },
            };
          }

          // mídia: a Evolution baixa o arquivo e sobe no WhatsApp antes de responder (vídeo de 16 MB leva mais)
          const response = await fetch(`${baseUrl}/message/${media ? 'sendMedia' : 'sendText'}/${instanceName}`, {
            method: 'POST',
            headers: { 'apikey': evolutionApiKey, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(media ? 90000 : 25000),
          });

          sendResult = await response.json();
          if (!response.ok) throw new Error(`Evolution API error: ${JSON.stringify(sendResult)}`);

          await recordSuccess(circuitConfig);

        } else if (providerName === 'meta') {
          const accessToken = channel.access_token;
          const phoneNumberId = channel.provider_account_id;
          if (!accessToken || !phoneNumberId) throw new Error('Meta channel not properly configured');

          const response = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(media
              ? metaMediaBody(item.to_phone_e164.replace(/\D/g, ''), media, mediaUrl, caption)
              : {
                messaging_product: 'whatsapp',
                to: item.to_phone_e164.replace(/\D/g, ''),
                type: 'text',
                text: { body: payload.text || payload.content },
              }),
          });

          sendResult = await response.json();
          if (!response.ok) throw new Error(`Meta API error: ${JSON.stringify(sendResult)}`);

          await recordSuccess(circuitConfig);

        } else {
          throw new Error(`Unknown provider: ${providerName}`);
        }

        const providerMsgId = sendResult?.key?.id || sendResult?.messageId || sendResult?.messages?.[0]?.id;

        await supabase.from('outbound_queue').update({ status: 'sent' }).eq('id', item.id);

        if (item.message_id) {
          await supabase.from('messages').update({
            status: 'sent',
            provider_message_id: providerMsgId || null,
            metadata: { ...((payload.metadata as Record<string, unknown>) || {}), provider_response: sendResult },
          }).eq('id', item.message_id);
        }

        log.info(`Sent queue item`, { itemId: item.id, providerMsgId });
        processed++;
      } catch (err: unknown) {
        const errorMsg = (err as Error)?.message || 'Unknown error';
        // Numero sem WhatsApp: falha definitiva ja na 1a tentativa e fora do disjuntor
        // (antes 5 contatos assim seguidos abriam o disjuntor e travavam o envio de TODOS os clientes da loja).
        // Tempo esgotado: pode ter saido. Nao repete (duplicaria); fica como falha visivel para o atendente decidir.
        const unconfirmed = isAmbiguousSendError(errorMsg);
        const permanent = isPermanentRecipientError(errorMsg) || unconfirmed;
        const newAttempts = permanent ? MAX_ATTEMPTS : (item.attempts || 0) + 1;
        const tenantId = item.tenant_id;
        const providerName = item.channel?.provider;

        // Record circuit breaker failure
        if (!permanent && providerName && tenantId) {
          await recordFailure({ provider: providerName, tenantId }, errorMsg);
        }

        if (newAttempts >= MAX_ATTEMPTS) {
          await supabase.from('outbound_queue').update({
            status: 'dead', attempts: newAttempts, last_error: errorMsg,
          }).eq('id', item.id);

          if (item.message_id) {
            await supabase.from('messages').update({
              status: 'failed', error_json: { error: errorMsg, attempts: newAttempts, ...(permanent ? { code: unconfirmed ? 'send_unconfirmed' : 'recipient_unreachable' } : {}) },
            }).eq('id', item.message_id);
          }

          // Nao entregue de vez: devolve o token (menos quando pode ter saido).
          if (item.message_id && !unconfirmed) await refundMessageToken(supabase, tenantId, item.message_id);

          // Send to unified dead letter queue
          await sendToDeadLetter({
            tenant_id: tenantId,
            source_queue: "outbound_queue",
            source_item_id: item.id,
            channel_type: "whatsapp",
            channel_id: item.channel?.id,
            destination: item.to_phone_e164,
            payload: item.payload_json as Record<string, unknown>,
            error_message: errorMsg,
            attempts: newAttempts,
            correlation_id: correlationId,
          });

          log.error(`Dead letter`, { itemId: item.id, attempts: newAttempts, error: errorMsg });
          dead++;
        } else {
          const backoffSeconds = 10 * Math.pow(3, newAttempts - 1);
          const nextRetry = new Date(Date.now() + backoffSeconds * 1000).toISOString();

          await supabase.from('outbound_queue').update({
            status: 'failed', attempts: newAttempts, next_retry_at: nextRetry, last_error: errorMsg,
          }).eq('id', item.id);

          log.warn(`Retry scheduled`, { itemId: item.id, attempt: newAttempts, nextRetry });
          failed++;
        }
      }
    }

    log.info(`Queue results`, { processed, failed, dead });

    await recordMetrics({
      functionName: FUNCTION_NAME,
      correlationId,
      status: dead > 0 ? "error" : "ok",
      durationMs: elapsed(),
      itemsProcessed: processed,
      itemsFailed: failed,
      itemsDead: dead,
    });

    return new Response(JSON.stringify({ processed, failed, dead, correlationId }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error: unknown) {
    if (error instanceof Response) return error;
    log.error("Worker error", { error: error instanceof Error ? error.message : String(error) });
    await recordMetrics({
      functionName: FUNCTION_NAME,
      correlationId,
      status: "error",
      durationMs: elapsed(),
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    return new Response(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
