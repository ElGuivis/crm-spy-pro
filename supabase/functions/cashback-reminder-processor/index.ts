import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
import { buildSafeMailOptions } from "../_shared/mime-safe.ts";
import { requireInternalAuth } from "../_shared/auth-guard.ts";
import { readSmtpPassword } from "../_shared/credential-helpers.ts";
import { publicCorsHeaders as corsHeaders } from "../_shared/cors.ts";
import { getCorrelationId, createLogger } from "../_shared/correlation.ts";
import { ensureAutomationConversation } from "../_shared/automation-conversation.ts";
import { sendWhatsAppMessage as sharedSendWhatsApp, type WhatsAppConfig } from "../_shared/whatsapp-sender.ts";
import { claimWhatsAppSlot } from "../_shared/whatsapp-pace.ts";
import { canContact, recordTouches } from "../_shared/contact-policy.ts";
import { unsubscribeFor } from "../_shared/email-unsubscribe-link.ts";
import { brtDate, brtDayStartIso, inSendWindow } from "../_shared/brt.ts";
import { paceQuota, pauseBetweenSends } from "../_shared/send-pacing.ts";
import { storeHostsLoader, tagStoreLinks } from "../_shared/store-link-utm.ts";
import { isPermanentRecipientError } from "../_shared/outbound-errors.ts";

const RUN_BUDGET_MS = 110_000; // o runtime derruba a chamada perto de 150 s

// Module-level logger (overridden per-request with correlation ID)
let log = createLogger("cashback-reminder-processor", "init");

// ============= UTILITY FUNCTIONS =============

function formatPhoneNumber(phone: string): string {
  let cleaned = phone.replace(/\D/g, '');
  if (cleaned.startsWith('0')) cleaned = cleaned.substring(1);
  if (!cleaned.startsWith('55') && cleaned.length <= 11) cleaned = '55' + cleaned;
  return cleaned;
}

async function sendEmail(
  smtpHost: string, smtpPort: number, smtpUser: string, smtpPass: string,
  senderName: string, senderEmail: string | undefined,
  to: string, subject: string, text: string, html?: string, headers?: Record<string, string>
): Promise<{ success: boolean; error?: string }> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const client = new SMTPClient({
        connection: { hostname: smtpHost, port: smtpPort, tls: smtpPort === 465, auth: { username: smtpUser, password: smtpPass } }
      });
      await client.send(buildSafeMailOptions({
        from: senderEmail ? `${senderName} <${senderEmail}>` : `${senderName} <${smtpUser}>`,
        to, subject, text, html: html || undefined, headers,
      }) as never);
      await client.close();
      log.info(`[EMAIL] ✅ Sent to ${to}`);
      return { success: true };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error';
      if (errorMsg.includes('auth')) return { success: false, error: errorMsg };
    }
    if (attempt < 3) await new Promise(r => setTimeout(r, Math.pow(2, attempt - 1) * 1000));
  }
  return { success: false, error: 'Max retries exceeded' };
}

// NOTE: Duplicate sendEmail removed — single definition above (lines 23-47)

// ============= MAIN PROCESSOR =============

Deno.serve(async (req) => {
  const cid = getCorrelationId(req);
  log = createLogger("cashback-reminder-processor", cid);
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  try {
    requireInternalAuth(req);

    if (!inSendWindow()) { // lembrete ao cliente só entre 08h e 21h de Brasília; o cron de cada hora tenta de novo
      return new Response(JSON.stringify({ success: true, message: 'Fora da janela de envio', processed: 0 }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

    const evolutionUrl = Deno.env.get('EVOLUTION_API_URL');
    const evolutionApiKey = Deno.env.get('EVOLUTION_API_KEY');

    const supabase = createClient(supabaseUrl, supabaseKey);
    const today = brtDate(); // dia em Brasília
    log.info(`Processing reminders for date: ${today}`);

    // só o que está "sending" há mais de 10 min foi interrompido; o que outra rodada está enviando agora não é tocado
    const stuckBefore = new Date(Date.now() - 10 * 60_000).toISOString();
    await supabase.from('cashback_reminders').update({ status: 'failed', error_message: 'Interrompido durante o envio (conferir se chegou)' }).eq('status', 'sending').lt('updated_at', stuckBefore);

    const { data: pendingReminders, error: fetchError } = await supabase
      .from('cashback_reminders')
      .select(`*, coupon:generated_coupons(id, coupon_code, customer_name, customer_email, customer_phone, expires_at, used_at, li_ativo), config:cashback_configs(*, whatsapp_integration:integrations!cashback_configs_whatsapp_integration_id_fkey(id, metadata))`)
      .eq('status', 'pending')
      .lte('scheduled_date', today)
      .limit(50);

    if (fetchError) throw new Error(`Failed to fetch reminders: ${fetchError.message}`);

    if (!pendingReminders || pendingReminders.length === 0) {
      log.info('No pending reminders to process');
      return new Response(JSON.stringify({ success: true, message: 'No pending reminders', processed: 0 }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }

    log.info(`Found ${pendingReminders.length} pending reminders`);
    let processedCount = 0, successCount = 0, failedCount = 0;
    // ritmo: divide os lembretes do dia pelas execuções que restam na janela (não sai tudo de uma vez)
    const { data: lastSent } = await supabase.from('cashback_reminders').select('sent_at').gte('sent_at', brtDayStartIso()).order('sent_at', { ascending: false }).limit(1).maybeSingle();
    const quota = paceQuota(pendingReminders.length, lastSent?.sent_at ? new Date(lastSent.sent_at as string) : null);
    if (quota === 0) {
      return new Response(JSON.stringify({ success: true, message: 'Ainda não é a hora do próximo envio', processed: 0 }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
    }
    const runStartedAt = Date.now();
    log.info(`Cota desta execução: ${quota} de ${pendingReminders.length}`);
    const storeHostsFor = storeHostsLoader(supabase);

    for (const reminder of pendingReminders) {
      if (processedCount >= quota || Date.now() - runStartedAt > RUN_BUDGET_MS) break;
      // reivindica o lembrete de forma atômica: duas rodadas ao mesmo tempo nunca enviam o mesmo
      const { data: mine } = await supabase.from('cashback_reminders').update({ status: 'sending' }).eq('id', reminder.id).eq('status', 'pending').select('id').maybeSingle();
      if (!mine) continue;
      processedCount++;

      if (reminder.coupon?.li_ativo === false) {
        await supabase.from('cashback_reminders').update({ status: 'skipped', error_message: 'Cupom desativado' }).eq('id', reminder.id);
        continue;
      }

      if (reminder.coupon?.used_at) {
        await supabase.from('cashback_reminders').update({ status: 'skipped', error_message: 'Coupon already used' }).eq('id', reminder.id);
        continue;
      }

      if (reminder.coupon?.expires_at && new Date(reminder.coupon.expires_at) < new Date()) {
        await supabase.from('cashback_reminders').update({ status: 'skipped', error_message: 'Coupon already expired' }).eq('id', reminder.id);
        continue;
      }

      try {
        const tenantId = reminder.tenant_id;
        if (tenantId) {
          const { data: hasTokens } = await supabase.rpc('has_enough_tokens', { _tenant_id: tenantId, _amount: 5 });
          if (!hasTokens) {
            await supabase.from('cashback_reminders').update({ status: 'skipped', error_message: 'Tokens insuficientes' }).eq('id', reminder.id);
            continue;
          }
        }

        let whatsappSent = false, emailSent = false, waNoAccount = false;
        const config = reminder.config;
        // lembrete agendado antes da etiqueta: o link da loja sai com utm_campaign=crm-cashback-lembrete (o que já tem etiqueta fica igual)
        if (tenantId && reminder.message) reminder.message = tagStoreLinks(reminder.message, await storeHostsFor(tenantId), { campaign: 'crm-cashback-lembrete' });
        // regra única de contato: lembrete não entra no limite diário (o cupom está vencendo), mas respeita supressão e bloqueio
        const waRule = reminder.coupon?.customer_phone ? await canContact(supabase, reminder.tenant_id, { phone: reminder.coupon.customer_phone }, 'cashback_reminder') : { ok: true as const };
        const emRule = reminder.coupon?.customer_email ? await canContact(supabase, reminder.tenant_id, { email: reminder.coupon.customer_email }, 'cashback_reminder') : { ok: true as const };

        // Send WhatsApp directly
        if (config?.send_via_whatsapp !== false && reminder.coupon?.customer_phone && waRule.ok && evolutionUrl && evolutionApiKey && config?.whatsapp_integration?.metadata) {
          const metadata = config.whatsapp_integration.metadata as Record<string, unknown>;
          const instanceName = (metadata.instanceName || metadata.instance_name) as string;
          // ritmo por número: sem a vez agora, o lembrete vai para a fila (message_queue, mais abaixo), que também respeita o ritmo
          if (instanceName && reminder.message && await claimWhatsAppSlot(supabase, instanceName, 'reminder')) {
            const waConfig: WhatsAppConfig = { evolutionApiUrl: evolutionUrl, evolutionApiKey, instanceName };
            const result = await sharedSendWhatsApp(waConfig, reminder.coupon.customer_phone, reminder.message);
            whatsappSent = result.success;
            waNoAccount = !result.success && !!result.error && isPermanentRecipientError(result.error); // número sem WhatsApp: não adianta repetir

            // Create automation conversation for reminder
            if (whatsappSent && config?.whatsapp_integration_id) {
              try {
                await ensureAutomationConversation({
                  supabase,
                  tenantId: config.tenant_id,
                  customerPhone: reminder.coupon.customer_phone,
                  integrationId: config.whatsapp_integration_id,
                  messageContent: reminder.message,
                  automationType: 'cashback_reminder',
                  metadata: { customer_name: reminder.coupon.customer_name },
                });
              } catch (_e) { /* ignore */ }
            }
          }
        }

        // Send Email directly
        if (reminder.coupon?.customer_email && emRule.ok && config?.send_via_email && config?.email_integration_id) {
          const { data: emailInt } = await supabase.from('email_integrations').select('id, name, tenant_id, smtp_host, smtp_port, smtp_user, smtp_password_encrypted, smtp_secure, smtp_tls, sender_email, sender_name, reply_to, is_active').eq('id', config.email_integration_id).single();
          if (emailInt?.smtp_host) {
            const smtpPass = await readSmtpPassword(supabase, emailInt) || "";
            // link de descadastro (obrigatório): quem clicar entra na lista de supressão
            const unsub = await unsubscribeFor(supabase, supabaseUrl, reminder.tenant_id, 'cashback_reminder', reminder.coupon.customer_email, reminder.coupon.customer_name);
            if (!unsub) log.error(`[CASHBACK-REMINDER] não foi possível criar o link de descadastro para ${reminder.coupon.customer_email}`);
            const result = await sendEmail(emailInt.smtp_host, emailInt.smtp_port || 587, emailInt.smtp_user, smtpPass, emailInt.name || emailInt.sender_name || 'Loja', emailInt.sender_email, reminder.coupon.customer_email, `Lembrete: Seu cupom ${reminder.coupon.coupon_code} está expirando!`, unsub ? reminder.message + unsub.textFooter : reminder.message, undefined, unsub?.headers);
            emailSent = result.success;
          }
        }

        await recordTouches(supabase, reminder.tenant_id, [
          ...(whatsappSent ? [{ target: { phone: reminder.coupon?.customer_phone, email: reminder.coupon?.customer_email }, channel: 'whatsapp' as const, purpose: 'cashback_reminder' as const, ref: reminder.id }] : []),
          ...(emailSent ? [{ target: { email: reminder.coupon?.customer_email, phone: reminder.coupon?.customer_phone }, channel: 'email' as const, purpose: 'cashback_reminder' as const, ref: reminder.id }] : []),
        ]);

        // Queue failed messages for retry
        if (!whatsappSent && !waNoAccount && waRule.ok && config?.send_via_whatsapp !== false && reminder.coupon?.customer_phone && config?.whatsapp_integration_id) {
          await supabase.from('message_queue').insert({
            tenant_id: tenantId,
            channel: 'whatsapp',
            recipient: reminder.coupon.customer_phone,
            message_content: reminder.message,
            whatsapp_integration_id: config.whatsapp_integration_id,
            reference_type: 'cashback_reminder',
            reference_id: reminder.id,
            metadata: { coupon_code: reminder.coupon?.coupon_code, reminder_number: reminder.reminder_number }
          });
          log.info(`[CASHBACK-REMINDER] WhatsApp queued for retry - reminder ${reminder.id}`);
        }

        if (!emailSent && emRule.ok && reminder.coupon?.customer_email && config?.send_via_email && config?.email_integration_id) {
          await supabase.from('message_queue').insert({
            tenant_id: tenantId,
            channel: 'email',
            recipient: reminder.coupon.customer_email,
            message_content: reminder.message,
            subject: `Lembrete: Seu cupom ${reminder.coupon.coupon_code} está expirando!`,
            email_integration_id: config.email_integration_id,
            reference_type: 'cashback_reminder',
            reference_id: reminder.id,
            metadata: { coupon_code: reminder.coupon?.coupon_code, reminder_number: reminder.reminder_number }
          });
          log.info(`[CASHBACK-REMINDER] Email queued for retry - reminder ${reminder.id}`);
        }

        // Mark as sent if at least one channel delivered or queued for retry
        const anyQueued = (!whatsappSent && !waNoAccount && config?.send_via_whatsapp !== false && reminder.coupon?.customer_phone && config?.whatsapp_integration_id) || (!emailSent && reminder.coupon?.customer_email && config?.send_via_email);
        if (waNoAccount && !emailSent && !anyQueued) throw new Error('Número sem WhatsApp');

        if (whatsappSent || emailSent || anyQueued) {
          // Only deduct tokens if at least one channel actually delivered
          if ((whatsappSent || emailSent) && tenantId) {
            await supabase.rpc('deduct_tokens', { _tenant_id: tenantId, _amount: 5, _type: 'automation', _description: `Lembrete ${reminder.reminder_number} - Cupom ${reminder.coupon?.coupon_code}`, _reference_id: reminder.id });
          }
          await supabase.from('cashback_reminders').update({ status: 'sent', sent_at: new Date().toISOString() }).eq('id', reminder.id);
          await supabase.from('cashback_executions').insert({ config_id: reminder.config_id, coupon_id: reminder.coupon_id, reminder_id: reminder.id, coupon_code: reminder.coupon?.coupon_code, action_type: 'reminder_sent', status: (whatsappSent || emailSent) ? 'success' : 'queued', tokens_used: (whatsappSent || emailSent) ? 5 : 0, tenant_id: tenantId, metadata: { reminder_number: reminder.reminder_number, whatsapp_sent: whatsappSent, email_sent: emailSent } });
          successCount++;
          if (processedCount < quota) await pauseBetweenSends(quota);
        } else {
          throw new Error('No channels configured');
        }
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : 'Unknown error';
        await supabase.from('cashback_reminders').update({ status: 'failed', error_message: errorMsg }).eq('id', reminder.id);
        await supabase.from('cashback_executions').insert({ config_id: reminder.config_id, coupon_id: reminder.coupon_id, reminder_id: reminder.id, coupon_code: reminder.coupon?.coupon_code, action_type: 'reminder_sent', status: 'failed', error_message: errorMsg, tokens_used: 0 });
        failedCount++;
      }
    }

    log.info(`Complete. Processed: ${processedCount}, Success: ${successCount}, Failed: ${failedCount}`);
    return new Response(JSON.stringify({ success: true, processed: processedCount, success_count: successCount, failed_count: failedCount }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  } catch (error: unknown) {
    if (error instanceof Response) return error;
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    log.error('Reminder processor error:', errorMessage);
    return new Response(JSON.stringify({ success: false, error: errorMessage }), { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  }
});
