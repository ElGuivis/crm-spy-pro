import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { requireUserOrInternalAuth } from "../_shared/auth-guard.ts";
import { requireResource } from "../_shared/resource-guard.ts";
import { getRestrictedCorsHeaders } from "../_shared/cors.ts";
import { getCorrelationId, createLogger } from "../_shared/correlation.ts";
import { canContact, recordTouches, REASON_TEXT } from "../_shared/contact-policy.ts";
import { deferUntil, eligibleFilter, secondsUntilNextDeferred } from "./deferred.ts";
import { secondsUntilNextBrtDay, isWithinSendingWindow } from "./pacing.ts";
import { pickNumber, speedFactor } from "./numbers.ts";
import { renderBulkMessage, pickVariant } from "../_shared/spintax.ts";
import { storeHostsLoader, tagStoreLinks } from "../_shared/store-link-utm.ts";
import { utmSlug } from "../_shared/email-tracking.ts";
import { hasWhatsApp, isConnectionError, typingDelayMs, PAUSE_REASONS } from "./evolution-guard.ts";
import { settleStuckSending } from "./stuck.ts";

const TOKENS_PER_MESSAGE = 2;

function formatPhoneNumber(phone: string): string {
  let cleaned = phone.replace(/\D/g, "");
  if (cleaned.startsWith("0")) cleaned = cleaned.substring(1);
  if (!cleaned.startsWith("55") && cleaned.length <= 11) cleaned = "55" + cleaned;
  return cleaned;
}

serve(async (req) => {
  const corsHeaders = getRestrictedCorsHeaders(req);

  const cid = getCorrelationId(req);
  const log = createLogger("bulk-campaign-processor", cid);
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const auth = await requireUserOrInternalAuth(req);
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const evolutionApiUrl = Deno.env.get("EVOLUTION_API_URL");
    const evolutionApiKey = Deno.env.get("EVOLUTION_API_KEY");

    if (!evolutionApiUrl || !evolutionApiKey) {
      return new Response(JSON.stringify({ error: "Evolution API not configured" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(supabaseUrl, supabaseServiceKey);
    const { campaign_id } = await req.json();

    if (!campaign_id) {
      return new Response(JSON.stringify({ error: "campaign_id required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // IDOR protection: validate campaign belongs to user's tenant on user calls
    if (!auth.isInternal && auth.tenantId) {
      await requireResource(supabase, "bulk_campaigns", campaign_id, auth.tenantId, req);
    }

    // Load campaign
    const { data: campaign, error: campErr } = await supabase
      .from("bulk_campaigns")
      .select("id, tenant_id, name, status, message_template, message_variants, whatsapp_integration_id, whatsapp_integration_ids, last_integration_id, media_url, media_type, delay_seconds, delay_max_seconds, sent_count, failed_count, total_tokens_used, timezone, sending_schedule, daily_limit, daily_limit_step, pause_reason")
      .eq("id", campaign_id)
      .single();

    if (campErr || !campaign) {
      return new Response(JSON.stringify({ error: "Campaign not found" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (campaign.status !== "processing") {
      return new Response(JSON.stringify({ error: "Campaign not in processing state" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // ===== CONCURRENCY LOCK =====
    // Atomically try to acquire the processing lock. If another invocation already
    // holds the lock OR if next_send_at is still in the future, skip silently.
    // This prevents the scheduler (cron) and the self-reinvocation from sending
    // multiple messages in parallel and breaking the configured interval.
    const minDelay = campaign.delay_seconds || 120;
    const maxDelay = campaign.delay_max_seconds || 360;
    // Lock must outlive the worst-case delay so no concurrent invocation
    // (scheduler cron or accidental re-invoke) can break the interval.
    const lockSeconds = Math.max(120, maxDelay + 60);
    const { data: lockAcquired } = await supabase.rpc("try_acquire_bulk_campaign_lock", {
      _campaign_id: campaign_id,
      _lock_seconds: lockSeconds,
    });

    if (!lockAcquired) {
      log.info(`🔒 Skipping ${campaign_id} — another invocation is active or next_send_at is in the future.`);
      return new Response(JSON.stringify({ success: true, skipped: "locked_or_throttled" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Contato preso em "enviando" (chamada anterior caiu no envio): vira falha, nunca volta à fila.
    const stuck = await settleStuckSending(supabase, campaign_id);
    if (stuck > 0) {
      campaign.failed_count = (campaign.failed_count || 0) + stuck;
      await supabase.from("bulk_campaigns").update({ failed_count: campaign.failed_count }).eq("id", campaign_id);
      log.warn(`${stuck} contato(s) preso(s) em 'sending' marcados como envio não confirmado (sem reenvio)`);
    }

    // Get pending contacts
    const { data: contacts, error: conErr } = await supabase
      .from("campaign_contacts")
      .select("id, campaign_id, phone, name, variables, status, created_at")
      .eq("campaign_id", campaign_id)
      .eq("status", "pending")
      .or(eligibleFilter(new Date().toISOString())) // adiados por regra temporária esperam a vez deles
      .order("created_at", { ascending: true })
      .limit(1); // Process 1 contact per invocation to avoid 150s timeout

    if (conErr) throw conErr;

    if (!contacts || contacts.length === 0) {
      // Só sobraram contatos adiados (limite diário/prioridade): a campanha espera o primeiro deles, não conclui.
      const waitSeconds = await secondsUntilNextDeferred(supabase, campaign_id);
      if (waitSeconds !== null) {
        await supabase.rpc("release_bulk_campaign_lock", { _campaign_id: campaign_id, _next_send_seconds: waitSeconds });
        return new Response(JSON.stringify({ success: true, waiting_deferred_seconds: waitSeconds }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      // All done
      await supabase.from("bulk_campaigns").update({
        status: "completed",
        completed_at: new Date().toISOString(),
      }).eq("id", campaign_id);

      return new Response(JSON.stringify({ success: true, message: "Campaign completed" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const baseUrl = evolutionApiUrl.replace(/\/$/, "");
    let sentCount = 0;
    let failedCount = 0;
    let stoppedByWindow = false;

    let note: string | null = null; // aviso no cartão (ex.: um dos números caiu e os outros seguem)
    const saveStats = (clearReason = false) => supabase.from("bulk_campaigns").update({
      ...(clearReason && campaign.pause_reason !== note ? { pause_reason: note } : {}),
      sent_count: (campaign.sent_count || 0) + sentCount,
      failed_count: (campaign.failed_count || 0) + failedCount,
      total_tokens_used: (campaign.total_tokens_used || 0) + sentCount * TOKENS_PER_MESSAGE,
    }).eq("id", campaign_id);

    // Número caído/restrito: pausa em vez de queimar a lista com "Connection Closed".
    const pauseForConnection = async (reason: string) => {
      await supabase.from("bulk_campaigns").update({
        status: "paused", pause_reason: reason, processing_lock_until: null, next_send_at: null,
      }).eq("id", campaign_id);
      log.warn(`⛔ Campanha pausada: ${reason}`);
      return new Response(JSON.stringify({ success: false, paused: true, reason }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    };

    // Número da vez (revezamento entre os números da campanha; pula desconectado e quem bateu o limite do dia)
    const pick = await pickNumber(supabase, baseUrl, evolutionApiKey, campaign);
    if (!pick.ok) {
      if (pick.wait === "pause") return await pauseForConnection(pick.reason || PAUSE_REASONS.disconnected);
      if (pick.wait === "daily") {
        const wait = secondsUntilNextBrtDay();
        await supabase.from("bulk_campaigns").update({ pause_reason: pick.reason }).eq("id", campaign_id);
        await supabase.rpc("release_bulk_campaign_lock", { _campaign_id: campaign_id, _next_send_seconds: wait });
        log.info(`📉 ${pick.reason} Volta em ${wait}s`);
        return new Response(JSON.stringify({ success: true, skipped: "daily_limit" }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      // Evolution fora do ar ou lenta: tenta de novo em 2 min, sem gastar contato.
      await supabase.rpc("release_bulk_campaign_lock", { _campaign_id: campaign_id, _next_send_seconds: 120 });
      return new Response(JSON.stringify({ success: false, skipped: "evolution_unreachable" }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const instanceName = pick.number.instanceName;
    note = pick.note;
    // links da loja saem com utm_campaign=crm-disparo-<nome do disparo> (a loja só guarda utm_campaign no pedido)
    const storeHosts = await storeHostsLoader(supabase)(campaign.tenant_id);
    const utmTag = { campaign: `crm-disparo-${utmSlug(campaign.name || "whatsapp") || "whatsapp"}`.slice(0, 80) };

    for (const contact of contacts) {
      // Check if campaign was paused
      const { data: currentCampaign } = await supabase
        .from("bulk_campaigns")
        .select("status")
        .eq("id", campaign_id)
        .single();

      if (currentCampaign?.status !== "processing") {
        log.info("⏸️ Campaign paused or cancelled, stopping processing");
        break;
      }

      // Check sending schedule window
      const sendingSchedule = campaign.sending_schedule as Record<string, { start: string; end: string }> | null;
      if (!isWithinSendingWindow(sendingSchedule, campaign.timezone)) {
        log.info("🕐 Outside sending window, stopping. Scheduler will resume when window opens.");
        stoppedByWindow = true;
        break;
      }

      // Check tokens
      const { data: hasTokens } = await supabase.rpc("has_enough_tokens", {
        _tenant_id: campaign.tenant_id,
        _amount: TOKENS_PER_MESSAGE,
      });

      if (!hasTokens) {
        log.warn("⚠️ Insufficient tokens, pausing campaign");
        await supabase.from("bulk_campaigns").update({ status: "paused" }).eq("id", campaign_id);
        break;
      }

      // regra única de contato (telefone bloqueado, limite diário, prioridade de quem recebeu mensagem automática há pouco)
      const rule = await canContact(supabase, campaign.tenant_id, { phone: contact.phone }, "bulk");
      const retryAfter = !rule.ok && !rule.permanent ? deferUntil((contact as { created_at?: string }).created_at) : null;
      if (retryAfter) { // regra temporária (limite diário, prioridade): fica na fila e tenta de novo depois
        await supabase.from("campaign_contacts").update({ retry_after: retryAfter, error_message: `Aguardando: ${REASON_TEXT[(rule as { reason: string }).reason] ?? "regras de contato"}` }).eq("id", contact.id);
        continue;
      }
      if (!rule.ok) {
        await supabase.from("campaign_contacts").update({ status: "failed", error_message: `Pulado pelas regras de contato: ${REASON_TEXT[rule.reason] ?? rule.reason}` }).eq("id", contact.id);
        failedCount++;
        await supabase.from("bulk_campaigns").update({ failed_count: (campaign.failed_count || 0) + failedCount }).eq("id", campaign_id);
        continue;
      }

      // Número sem WhatsApp: não envia (envio para número inexistente pesa contra o chip).
      const formattedPhone = formatPhoneNumber(contact.phone);
      if (await hasWhatsApp(baseUrl, evolutionApiKey, instanceName, formattedPhone) === false) {
        await supabase.from("campaign_contacts").update({ status: "failed", error_message: "Número sem WhatsApp (não enviado)" }).eq("id", contact.id);
        failedCount++;
        await supabase.from("bulk_campaigns").update({ failed_count: (campaign.failed_count || 0) + failedCount }).eq("id", campaign_id);
        continue;
      }

      // Update status to sending
      await supabase.from("campaign_contacts").update({ status: "sending" }).eq("id", contact.id);

      // Variáveis ({nome}...) e variações de texto ({Oi|Olá|Fala})
      const message = tagStoreLinks(renderBulkMessage(pickVariant(campaign.message_template, campaign.message_variants), contact.name, contact.variables as Record<string, unknown> | null), storeHosts, utmTag);

      const hasMedia = campaign.media_url && campaign.media_type && campaign.media_type !== "text";

      try {
        let response: Response;

        if (hasMedia) {
          // Determine Evolution API endpoint based on media type
          const mediaTypeMap: Record<string, string> = {
            image: "sendMedia",
            video: "sendMedia",
            audio: "sendWhatsAppAudio",
            document: "sendMedia",
          };
          const endpoint = mediaTypeMap[campaign.media_type] || "sendMedia";

          response = await fetch(`${baseUrl}/message/${endpoint}/${instanceName}`, {
            method: "POST",
            headers: {
              apikey: evolutionApiKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              number: formattedPhone,
              mediatype: campaign.media_type === "audio" ? "audio" : campaign.media_type,
              media: campaign.media_url,
              caption: message || undefined,
              fileName: campaign.media_type === "document" ? "documento" : undefined,
              delay: typingDelayMs(message || ""),
            }),
          });
        } else {
          response = await fetch(`${baseUrl}/message/sendText/${instanceName}`, {
            method: "POST",
            headers: {
              apikey: evolutionApiKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              number: formattedPhone,
              text: message,
              delay: typingDelayMs(message),
            }),
          });
        }

        const result = await response.json();

        if (response.ok) {
          const whatsappMessageId = result.key?.id || result.messageId;
          await supabase.from("campaign_contacts").update({
            status: "sent",
            sent_at: new Date().toISOString(),
            whatsapp_message_id: whatsappMessageId,
            sent_integration_id: pick.number.id,
            error_message: null, // limpa o "Aguardando" de quando foi adiado
          }).eq("id", contact.id);

          // Deduct tokens
          await supabase.rpc("deduct_tokens", {
            _tenant_id: campaign.tenant_id,
            _amount: TOKENS_PER_MESSAGE,
            _type: "bulk_campaign",
            _description: `Disparo em massa: ${campaign.name}`,
            _reference_id: contact.id,
          });

          sentCount++;
          await recordTouches(supabase, campaign.tenant_id, [{ target: { phone: contact.phone }, channel: "whatsapp", purpose: "bulk", ref: campaign_id }]);
          log.info(`✅ Sent to ${formattedPhone} via ${pick.number.name}`);

          // Update campaign stats immediately after each successful send
          await saveStats(true);
        } else if (isConnectionError(result)) {
          // culpa da conexão, não do contato: volta para a fila e pausa
          await supabase.from("campaign_contacts").update({ status: "pending" }).eq("id", contact.id);
          if (sentCount > 0) {
            await supabase.from("bulk_campaigns").update({
              sent_count: (campaign.sent_count || 0) + sentCount,
              total_tokens_used: (campaign.total_tokens_used || 0) + sentCount * TOKENS_PER_MESSAGE,
            }).eq("id", campaign_id);
          }
          if (pick.total === 1) return await pauseForConnection(PAUSE_REASONS.connection_error);
          // vários números: só este caiu; registra e tenta de novo em 1 min (o revezamento passa ao próximo)
          await supabase.from("bulk_campaigns").update({
            pause_reason: `${pick.number.name} fechou a conexão no envio (provável restrição). Enviando pelos outros números.`,
          }).eq("id", campaign_id);
          await supabase.rpc("release_bulk_campaign_lock", { _campaign_id: campaign_id, _next_send_seconds: 60 });
          return new Response(JSON.stringify({ success: false, skipped: "number_connection_error", number: pick.number.name }), {
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        } else {
          await supabase.from("campaign_contacts").update({
            status: "failed",
            error_message: JSON.stringify(result).substring(0, 500),
          }).eq("id", contact.id);
        failedCount++;
        log.error(`❌ Failed for ${formattedPhone}:`, result);

          // Update campaign stats immediately after each failure
          await saveStats();
        }
      } catch (err: unknown) {
        const errMsg = err instanceof Error ? err.message : "Unknown error";
        await supabase.from("campaign_contacts").update({
          status: "failed",
          error_message: errMsg.substring(0, 500),
        }).eq("id", contact.id);
        failedCount++;
        log.error(`❌ Error for ${formattedPhone}:`, errMsg);

        // Update campaign stats immediately after each error
        await saveStats();
      }

      // Delay is now applied between invocations (see below), not inside the request,
      // to avoid the 150s edge function idle timeout.
    }

    // Check if more contacts remain
    const { count: remaining } = await supabase
      .from("campaign_contacts")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campaign_id)
      .eq("status", "pending");

    const totalRemaining = remaining || 0;

    if (totalRemaining > 0) {
      if (stoppedByWindow) {
        log.info(`📋 ${totalRemaining} contacts remaining, waiting for sending window to resume`);
        // Release lock so the scheduler can pick it up when the window opens.
        await supabase.rpc("release_bulk_campaign_lock", {
          _campaign_id: campaign_id,
          _next_send_seconds: 60,
        });
      } else {
        // Schedule next batch in background after the humanized delay,
        // without blocking the current response (avoids 150s idle timeout).
        // Vários números disponíveis: +50% de velocidade por número extra (o intervalo de cada número
        // continua >= o configurado). Desconectado/limite do dia não contam (pick.available).
        const factor = pick.ok ? speedFactor(pick.available) : 1;
        const baseDelay = Math.floor(Math.random() * (maxDelay - minDelay + 1)) + minDelay;
        const randomDelay = Math.max(5, Math.round(baseDelay / factor));
        log.info(`📋 ${totalRemaining} remaining. Next batch in ${randomDelay}s (${factor}x)`);

        // Release the lock and set next_send_at so the cron scheduler does NOT
        // re-invoke before this delay has elapsed (prevents parallel sends).
        await supabase.rpc("release_bulk_campaign_lock", {
          _campaign_id: campaign_id,
          _next_send_seconds: randomDelay,
        });

        const functionUrl = `${supabaseUrl}/functions/v1/bulk-campaign-processor`;
        const scheduleNext = async () => {
          try {
            await new Promise((resolve) => setTimeout(resolve, randomDelay * 1000));
            await fetch(functionUrl, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${supabaseServiceKey}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ campaign_id }),
            });
          } catch (e) {
            log.error("Background re-invoke error", { error: String(e) });
          }
        };
        // EdgeRuntime.waitUntil keeps the worker alive after the response is sent
        const er = (globalThis as unknown as { EdgeRuntime?: { waitUntil: (p: Promise<unknown>) => void } }).EdgeRuntime;
        if (er?.waitUntil) {
          er.waitUntil(scheduleNext());
        } else {
          scheduleNext();
        }
      }
    } else {
      // All processed — release lock and mark completed
      await supabase.from("bulk_campaigns").update({
        status: "completed",
        completed_at: new Date().toISOString(),
        processing_lock_until: null,
        next_send_at: null,
      }).eq("id", campaign_id);
      log.info("🎉 Campaign completed!");
    }

    return new Response(
      JSON.stringify({ success: true, sent: sentCount, failed: failedCount, remaining: remaining || 0 }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error: unknown) {
    if (error instanceof Response) return error;
    log.error("❌ Bulk campaign error:", error);
    const errorMessage = error instanceof Error ? error.message : "Unknown error";
    return new Response(JSON.stringify({ error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
