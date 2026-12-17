import "https://deno.land/x/xhr@0.1.0/mod.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { requireInternalAuth } from "../_shared/auth-guard.ts";
import { liAuthHeader } from "../_shared/li-auth.ts";
import { issueCoupon } from "../_shared/coupon-issuer.ts";
import { canContact, recordTouches } from "../_shared/contact-policy.ts";
import { unsubscribeFor, withHtmlFooter } from "../_shared/email-unsubscribe-link.ts";

import { publicCorsHeaders as corsHeaders } from "../_shared/cors.ts";
import { getCorrelationId, createLogger, type Logger } from "../_shared/correlation.ts";
import { ensureAutomationConversation } from "../_shared/automation-conversation.ts";
import { sendWhatsAppMessage as sharedSendWhatsApp, type WhatsAppConfig } from "../_shared/whatsapp-sender.ts";
import { claimWhatsAppSlot, PACED_NOTE } from "../_shared/whatsapp-pace.ts";
import { sendEmail as sharedSendEmail, getEmailConfig } from "../_shared/email-sender.ts";
import { storeHostsLoader, tagStoreLinks } from "../_shared/store-link-utm.ts";
import type { CashbackPayload } from "./types.ts";
import { BRT_TZ, brtDate, brtDateAfter, inSendWindow, nextSendWindowStart } from "../_shared/brt.ts";
import { isPermanentRecipientError } from "../_shared/outbound-errors.ts";
import { buildCashbackSpec, creditFor, extraTemplateVars, isReversedStatus, releaseAtFor } from "../_shared/cashback-rules.ts";
import { claimCredit, deferCredit, isExcluded, markFinal, markReleased, markRetry, orderDeliveredAt, waitForDelivery, waitGracePeriod, type CashbackCredit } from "../_shared/cashback-credit.ts";

let log: Logger = createLogger("li-cashback", "init");

// ============= MAIN HANDLER =============

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const cid = getCorrelationId(req);
  log = createLogger("li-cashback", cid);
  const reply = (body: Record<string, unknown>, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  let claimed: CashbackCredit | null = null; // crédito em liberação (modo credit_id)
  let released = false;

  try {
    requireInternalAuth(req);

    const payload: CashbackPayload = await req.json();
    log.info('Cashback request received:', JSON.stringify(payload));

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const evolutionUrl = Deno.env.get('EVOLUTION_API_URL');
    const evolutionApiKey = Deno.env.get('EVOLUTION_API_KEY');

    const supabase = createClient(supabaseUrl, supabaseKey);

    // Só existe o modo liberação: sem credit_id o cupom sairia sem conferir entrega, cancelamento e exclusão.
    if (!payload.credit_id) return reply({ success: false, error: 'credit_id obrigatório' }, 400);

    // Modo liberação: o pedido já virou um crédito (cashback_credits); aqui ele é conferido de novo, vira cupom e o cliente é avisado.
    if (payload.credit_id) {
      claimed = await claimCredit(supabase, payload.credit_id);
      if (!claimed) return reply({ success: false, skipped: true, error: 'Crédito já processado ou não está pendente' });
      if (!inSendWindow()) { // mensagem ao cliente só entre 08h e 21h de Brasília
        await deferCredit(supabase, claimed.id, nextSendWindowStart());
        released = true;
        return reply({ success: false, skipped: true, deferred: true, error: 'Fora da janela de envio; liberação adiada' });
      }
      // O pedido pode ter mudado desde a compra: cancelado/devolvido e cliente excluído não ganham; sem entrega, espera.
      // (antes da checagem de saldo: sem tokens o crédito gastaria tentativas mesmo só esperando a entrega)
      const { data: ord } = await supabase.from('li_orders').select('id, status_name, created_at_remote, updated_at_remote').eq('tenant_id', claimed.tenant_id).eq('order_number', claimed.order_number).maybeSingle();
      if (!ord || isReversedStatus(ord.status_name)) {
        const why = `Pedido com status "${ord?.status_name ?? 'não encontrado'}" na liberação`;
        await markFinal(supabase, claimed.id, 'cancelled', why);
        released = true;
        return reply({ success: false, skipped: true, error: why });
      }
      if (await isExcluded(supabase, claimed.tenant_id, claimed.customer_email, claimed.customer_phone)) {
        await markFinal(supabase, claimed.id, 'skipped', 'Cliente na lista de exclusão');
        released = true;
        return reply({ success: false, skipped: true, error: 'Cliente na lista de exclusão' });
      }
      // Cupom só depois que o pedido chegou ao cliente (15/12/2026: com gatilho em "Pago"/"Enviado" saía antes da entrega).
      const deliveredAt = await orderDeliveredAt(supabase, claimed.tenant_id, ord.id as string, ord.status_name as string | null, ord.updated_at_remote as string | null);
      if (!deliveredAt) {
        await waitForDelivery(supabase, claimed.id, ord.status_name as string | null, ord.created_at_remote as string | null);
        released = true;
        return reply({ success: false, skipped: true, deferred: true, error: `Aguardando entrega (status "${ord.status_name}")` });
      }
      // Carência conta da ENTREGA (15/12/2026, decisão do usuário: os 7 dias de arrependimento contam do recebimento).
      const { data: delayCfg } = claimed.config_id
        ? await supabase.from('cashback_configs').select('release_delay_days').eq('id', claimed.config_id).maybeSingle()
        : { data: null };
      const graceDays = Number((delayCfg as { release_delay_days?: number } | null)?.release_delay_days ?? 0);
      const dueAt = releaseAtFor(deliveredAt, graceDays);
      if (dueAt > Date.now() + 60_000) {
        await waitGracePeriod(supabase, claimed.id, new Date(dueAt), deliveredAt, graceDays);
        released = true;
        return reply({ success: false, skipped: true, deferred: true, error: `Carência: libera em ${new Date(dueAt).toISOString()}` });
      }
      Object.assign(payload, {
        order_id: claimed.order_ref ?? claimed.order_number, order_number: claimed.order_number,
        customer_name: claimed.customer_name || 'Cliente', customer_email: claimed.customer_email || '',
        customer_phone: claimed.customer_phone || '', customer_cpf: claimed.customer_cpf || '',
        order_total: claimed.base_amount, tenant_id: claimed.tenant_id, integration_id: claimed.integration_id ?? undefined,
      });
    }

    // Get active cashback config with WhatsApp integration
    // FIX: Use tenant_id AND integration_id from payload for proper multi-tenant/multi-store isolation
    let configQuery = supabase
      .from('cashback_configs')
      .select(`
        *,
        whatsapp_integration:integrations!cashback_configs_whatsapp_integration_id_fkey(id, name, type, status, metadata)
      `)
      .eq('is_active', true);
    
    if (claimed?.config_id) configQuery = configQuery.eq('id', claimed.config_id);
    if (payload.tenant_id) {
      configQuery = configQuery.eq('tenant_id', payload.tenant_id);
      log.info(`[CASHBACK] Using tenant_id from payload: ${payload.tenant_id}`);
    }
    
    // FIX: Filter by integration_id if provided
    if (payload.integration_id) {
      configQuery = configQuery.eq('integration_id', payload.integration_id);
      log.info(`[CASHBACK] Using integration_id from payload: ${payload.integration_id}`);
    }
    
    const { data: config, error: configError } = await configQuery
      .limit(1)
      .maybeSingle();

    // If email is enabled, fetch email integration data separately
    let emailIntegrationData = null;
    if (config?.send_via_email && config?.email_integration_id) {
      const { data: emailData } = await supabase
        .from('email_integrations')
        .select('id, name, tenant_id, smtp_host, smtp_port, smtp_user, smtp_password_encrypted, smtp_secure, smtp_tls, sender_email, sender_name, reply_to, is_active')
        .eq('id', config.email_integration_id)
        .maybeSingle();
      emailIntegrationData = emailData;
    }

    if (configError || !config) {
      log.info('No active cashback config found');
      if (claimed) await markFinal(supabase, claimed.id, 'skipped', 'Cashback desligado ou sem configuração');
      return new Response(JSON.stringify({ 
        success: false, 
        error: 'No active cashback configuration' 
      }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Check if tenant has enough tokens
    const CASHBACK_TOKEN_COST = 5;
    const tenantId = config.tenant_id;
    
    if (tenantId) {
      const { data: hasTokens } = await supabase.rpc('has_enough_tokens', {
        _tenant_id: tenantId,
        _amount: CASHBACK_TOKEN_COST
      });

      if (!hasTokens) {
        log.info('Tenant does not have enough tokens');
        if (claimed) await markRetry(supabase, claimed, 'Tokens insuficientes');
        return new Response(JSON.stringify({ 
          success: false, 
          error: 'Tokens insuficientes para executar automação de cashback' 
        }), {
          headers: { ...corsHeaders, 'Content-Type': 'application/json' },
        });
      }
    }

    log.info('Active cashback config:', { id: config.id, pct: config.discount_percentage, delay: config.release_delay_days, wa: config.send_via_whatsapp }); // nunca o objeto inteiro: traz a chave da Evolution

    // Check minimum purchase value
    if (!claimed && config.min_purchase_value && payload.order_total < config.min_purchase_value) {
      log.info(`Order total ${payload.order_total} is below minimum ${config.min_purchase_value}`);
      return new Response(JSON.stringify({ 
        success: false, 
        error: `Order total is below minimum purchase value of ${config.min_purchase_value}` 
      }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // Idempotência: se já existe cupom de cashback deste pedido (ex.: queda do servidor entre criar o cupom e marcar o crédito), não cria outro.
    {
      const { data: dup } = await supabase.from('generated_coupons').select('id').eq('tenant_id', config.tenant_id).eq('order_id', String(payload.order_number)).eq('origin_type', 'cashback').limit(1).maybeSingle();
      if (dup) {
        if (claimed) { await markReleased(supabase, claimed.id, dup.id as string); released = true; }
        return reply({ success: false, skipped: true, error: 'Já existe cupom de cashback para este pedido' });
      }
    }

    // Get API key from integration - FIX: Use integration_id from config or payload
    const integrationIdToUse = config.integration_id || payload.integration_id;
    
    let integrationQuery = supabase
      .from('integrations')
      .select('id, api_key')
      .eq('type', 'loja_integrada')
      .eq('status', 'connected');
    
    if (integrationIdToUse) {
      integrationQuery = integrationQuery.eq('id', integrationIdToUse);
      log.info(`[CASHBACK] Using specific integration: ${integrationIdToUse}`);
    }
    
    const { data: integration } = await integrationQuery
      .limit(1)
      .maybeSingle();

    if (!integration?.api_key) {
      throw new Error('No connected Loja Integrada integration found');
    }

    const authHeader = liAuthHeader(integration.api_key);

    // Calculate cashback amount
    const cashbackAmount = claimed ? Number(claimed.credit_amount) : creditFor(payload.order_total, config);
    const cashbackPercentage = config.discount_percentage;
    if (!(cashbackAmount > 0)) {
      if (claimed) { await markFinal(supabase, claimed.id, 'skipped', 'Crédito zerado ou abaixo do mínimo'); released = true; }
      return reply({ success: false, skipped: true, error: 'Crédito zerado ou abaixo do mínimo' });
    }

    // Código de 5 caracteres (formato do cashback); a unicidade e as novas tentativas ficam por conta do emissor único
    const generateCode = () => {
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
      let code = '';
      for (let i = 0; i < 5; i++) code += chars.charAt(Math.floor(Math.random() * chars.length));
      return code;
    };

    // Calculate expiration date
    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + config.coupon_duration_days);

    // Cria o cupom (valor fixo calculado pelo percentual do pedido) pelo emissor único: livro-razão, 429, colisão de código
    const issued = await issueCoupon(supabase, {
      tenantId, integrationId: integration.id, auth: authHeader,
      origin: { type: 'cashback', id: config.id, ref: String(payload.order_number) },
      spec: buildCashbackSpec(config, cashbackAmount, { validade: brtDate(expiresAt), descricao: `Cashback do pedido #${payload.order_number}`, liCustomerId: claimed?.li_customer_id }),
      codeFactory: generateCode, percentageForRecord: cashbackPercentage, valueForRecord: cashbackAmount, orderRef: payload.order_number, cashbackConfigId: config.id,
      recipient: { name: payload.customer_name, email: payload.customer_email, phone: payload.customer_phone, cpf: payload.customer_cpf || null },
    });

    if (!issued.ok && issued.duplicate) {
      if (claimed) { await markFinal(supabase, claimed.id, 'skipped', 'Já existe cupom de cashback para o pedido'); released = true; }
      return reply({ success: false, skipped: true, error: issued.error });
    }
    if (!issued.ok) {
      log.error('Failed to create coupon:', issued.status, issued.error);
      await supabase.from('cashback_executions').insert({
        config_id: config.id,
        order_id: String(payload.order_id),
        order_number: payload.order_number,
        coupon_code: '',
        action_type: 'coupon_created',
        status: 'failed',
        error_message: `Failed to create coupon in LI: ${issued.status} - ${issued.error}`,
        tokens_used: 1
      });
      throw new Error(`Failed to create coupon: ${issued.status} - ${issued.error}`);
    }
    const couponCode = issued.code;
    const savedCoupon = { id: issued.ledgerId };
    log.info('Coupon created and recorded:', couponCode);
    if (claimed) { await markReleased(supabase, claimed.id, issued.ledgerId); released = true; }

    // textos: {{percentual_max}} e {{pedido_minimo}} além das variáveis de sempre
    const extra = extraTemplateVars(config, cashbackAmount);
    const fillExtra = (s?: string | null) => (s ? s.replace(/{{percentual_max}}/g, extra.percentual_max).replace(/{{pedido_minimo}}/g, extra.pedido_minimo) : s);
    for (const k of ['message_template', 'email_subject', 'email_body_text', 'email_body_html', 'reminder_1_message', 'reminder_2_message']) config[k] = fillExtra(config[k]);
    // links da loja saem com etiqueta de origem (a loja só guarda utm_campaign no pedido); HTML fica como está
    const storeHosts = await storeHostsLoader(supabase)(tenantId);
    const tagCb = (s: string | null | undefined, campaign: string, source?: string) => (s ? tagStoreLinks(s, storeHosts, { campaign, source }) : s);
    config.message_template = tagCb(config.message_template, 'crm-cashback');
    config.email_body_text = tagCb(config.email_body_text, 'crm-cashback', 'email');
    config.reminder_1_message = tagCb(config.reminder_1_message, 'crm-cashback-lembrete');
    config.reminder_2_message = tagCb(config.reminder_2_message, 'crm-cashback-lembrete');

    // Deduct tokens from tenant
    if (tenantId) {
      const { data: deductSuccess } = await supabase.rpc('deduct_tokens', {
        _tenant_id: tenantId,
        _amount: CASHBACK_TOKEN_COST,
        _type: 'automation',
        _description: `Cashback cupom ${couponCode} - Pedido #${payload.order_number}`,
        _reference_id: savedCoupon?.id || null
      });

      if (!deductSuccess) {
        log.error('Failed to deduct tokens');
      }
    }

    // Log successful coupon creation
    await supabase.from('cashback_executions').insert({
      config_id: config.id,
      coupon_id: savedCoupon?.id || null,
      order_id: String(payload.order_id),
      order_number: payload.order_number,
      coupon_code: couponCode,
      action_type: 'coupon_created',
      status: 'success',
      tokens_used: CASHBACK_TOKEN_COST,
      tenant_id: tenantId,
      metadata: {
        discount_percentage: cashbackPercentage,
        discount_value: cashbackAmount,
        expires_at: expiresAt.toISOString()
      }
    });

    // Prepare message data
    const customerFirstName = payload.customer_name.split(' ')[0];
    const formattedValidade = expiresAt.toLocaleDateString('pt-BR', { timeZone: BRT_TZ });
    const formattedValorCupom = `R$ ${cashbackAmount.toFixed(2).replace('.', ',')}`;

    // Schedule reminders if enabled
    const remindersToInsert = [];
    
    const reminder1Date = brtDateAfter(-(config.reminder_1_days_before || 7), expiresAt);
    const reminder2Date = brtDateAfter(-(config.reminder_2_days_before || 3), expiresAt);
    if (config.reminder_1_enabled && savedCoupon && reminder1Date > brtDate()) { // só agenda se a data ainda estiver no futuro
      
      const reminder1Message = (config.reminder_1_message || '')
        .replace(/\{\{cliente_nome\}\}/g, payload.customer_name)
        .replace(/\{\{cliente_primeiro_nome\}\}/g, customerFirstName)
        .replace(/\{\{valor_cupom\}\}/g, formattedValorCupom)
        .replace(/\{\{cupom\}\}/g, couponCode)
        .replace(/\{\{validade\}\}/g, formattedValidade)
        .replace(/\{\{dias_restantes\}\}/g, String(config.reminder_1_days_before || 7));
      
      remindersToInsert.push({
        coupon_id: savedCoupon.id,
        config_id: config.id,
        tenant_id: tenantId,
        reminder_number: 1,
        scheduled_date: reminder1Date,
        status: 'pending',
        message: reminder1Message,
      });
    }
    
    if (config.reminder_2_enabled && savedCoupon && reminder2Date > brtDate()) {
      
      const reminder2Message = (config.reminder_2_message || '')
        .replace(/\{\{cliente_nome\}\}/g, payload.customer_name)
        .replace(/\{\{cliente_primeiro_nome\}\}/g, customerFirstName)
        .replace(/\{\{valor_cupom\}\}/g, formattedValorCupom)
        .replace(/\{\{cupom\}\}/g, couponCode)
        .replace(/\{\{validade\}\}/g, formattedValidade)
        .replace(/\{\{dias_restantes\}\}/g, String(config.reminder_2_days_before || 3));
      
      remindersToInsert.push({
        coupon_id: savedCoupon.id,
        config_id: config.id,
        tenant_id: tenantId,
        reminder_number: 2,
        scheduled_date: reminder2Date,
        status: 'pending',
        message: reminder2Message,
      });
    }

    if (remindersToInsert.length > 0) {
      const { error: reminderError } = await supabase
        .from('cashback_reminders')
        .insert(remindersToInsert);
      
      if (reminderError) {
        log.error('Failed to schedule reminders:', reminderError);
      } else {
        log.info(`Scheduled ${remindersToInsert.length} reminders for coupon ${couponCode}`);
      }
    }

    // ============= SEND NOTIFICATIONS DIRECTLY =============
    let whatsappSent = false;
    let whatsappError: string | undefined;
    let emailSent = false;
    let emailError: string | undefined;

    // regra única de contato: e-mail suprimido ou telefone bloqueado não recebem (o cashback não conta no limite diário)
    const waRule = payload.customer_phone ? await canContact(supabase, tenantId, { phone: payload.customer_phone }, 'cashback') : { ok: true as const };
    const emRule = payload.customer_email ? await canContact(supabase, tenantId, { email: payload.customer_email }, 'cashback') : { ok: true as const };

    // Send WhatsApp message directly
    if (config.send_via_whatsapp && payload.customer_phone && waRule.ok && evolutionUrl && evolutionApiKey) {
      const whatsappIntegration = config.whatsapp_integration;
      
      if (whatsappIntegration?.metadata) {
        const metadata = whatsappIntegration.metadata as Record<string, unknown>;
        const instanceName = (metadata.instanceName || metadata.instance_name) as string;
        // ritmo por número: sem a vez agora, a mensagem vai para a fila (message_queue), que também respeita o ritmo
        const hasTurn = !!instanceName && await claimWhatsAppSlot(supabase, instanceName, 'transactional');
        if (instanceName && !hasTurn) whatsappError = PACED_NOTE;

        if (hasTurn) {
          const messageTemplate = config.message_template || 'Olá {{cliente_nome}}! 🎉 Obrigado pela sua compra! Use o cupom {{cupom}} e ganhe {{valor_cupom}} de desconto na próxima compra. Válido até {{validade}}.';
          
          const formattedMessage = messageTemplate
            .replace(/\{\{cliente_nome\}\}/g, payload.customer_name)
            .replace(/\{\{cliente_primeiro_nome\}\}/g, customerFirstName)
            .replace(/\{\{valor_cupom\}\}/g, formattedValorCupom)
            .replace(/\{\{cupom\}\}/g, couponCode)
            .replace(/\{\{validade\}\}/g, formattedValidade);

          log.info('[LI-CASHBACK] Sending WhatsApp message directly...');
          
          const waConfig: WhatsAppConfig = {
            evolutionApiUrl: evolutionUrl,
            evolutionApiKey,
            instanceName,
          };
          const result = await sharedSendWhatsApp(waConfig, payload.customer_phone, formattedMessage);
          
          whatsappSent = result.success;
          whatsappError = result.error;

          // Create automation conversation to prevent bot from responding to replies
          if (whatsappSent && whatsappIntegration?.id) {
            try {
              await ensureAutomationConversation({
                supabase,
                tenantId,
                customerPhone: payload.customer_phone,
                integrationId: whatsappIntegration.id,
                messageContent: formattedMessage,
                automationType: 'cashback',
                metadata: { customer_name: payload.customer_name },
              });
              log.info('[LI-CASHBACK] Automation conversation created/updated');
            } catch (autoConvErr) {
              log.error('[LI-CASHBACK] Failed to create automation conversation:', autoConvErr);
            }
          }
        }
      }
    }

    // Send Email directly if configured
    if (config.send_via_email && payload.customer_email && emRule.ok && emailIntegrationData) {
      const emailBodyText = (config.email_body_text || '')
        .replace(/\{\{cliente_nome\}\}/g, payload.customer_name)
        .replace(/\{\{cliente_primeiro_nome\}\}/g, customerFirstName)
        .replace(/\{\{valor_cupom\}\}/g, formattedValorCupom)
        .replace(/\{\{cupom\}\}/g, couponCode)
        .replace(/\{\{validade\}\}/g, formattedValidade);

      const emailBodyHtml = (config.email_body_html || '')
        .replace(/\{\{cliente_nome\}\}/g, payload.customer_name)
        .replace(/\{\{cliente_primeiro_nome\}\}/g, customerFirstName)
        .replace(/\{\{valor_cupom\}\}/g, formattedValorCupom)
        .replace(/\{\{cupom\}\}/g, couponCode)
        .replace(/\{\{validade\}\}/g, formattedValidade);

      const emailSubject = (config.email_subject || 'Seu cupom de desconto!')
        .replace(/\{\{cliente_nome\}\}/g, payload.customer_name)
        .replace(/\{\{cliente_primeiro_nome\}\}/g, customerFirstName)
        .replace(/\{\{cupom\}\}/g, couponCode);

      log.info('[LI-CASHBACK] Sending Email directly...');
      
      const { config: emailCfg, error: emailCfgErr } = await getEmailConfig(supabase, config.email_integration_id);
      if (emailCfg && !emailCfgErr) {
        // link de descadastro (obrigatório): quem clicar entra na lista de supressão
        const unsub = await unsubscribeFor(supabase, supabaseUrl, tenantId, 'cashback', payload.customer_email, payload.customer_name);
        if (!unsub) log.error(`[LI-CASHBACK] não foi possível criar o link de descadastro para ${payload.customer_email}`);
        const result = await sharedSendEmail(emailCfg, {
          to: payload.customer_email,
          subject: emailSubject,
          text: unsub ? emailBodyText + unsub.textFooter : emailBodyText,
          html: emailBodyHtml ? (unsub ? withHtmlFooter(emailBodyHtml, unsub.htmlFooter) : emailBodyHtml) : undefined,
          headers: unsub?.headers,
        });
        emailSent = result.success;
        emailError = result.error;
      }
    }

    log.info(`[LI-CASHBACK] Notifications sent: WhatsApp=${whatsappSent}, Email=${emailSent}`);
    await recordTouches(supabase, tenantId, [
      ...(whatsappSent ? [{ target: { phone: payload.customer_phone, email: payload.customer_email }, channel: 'whatsapp' as const, purpose: 'cashback' as const, ref: config.id }] : []),
      ...(emailSent ? [{ target: { email: payload.customer_email, phone: payload.customer_phone }, channel: 'email' as const, purpose: 'cashback' as const, ref: config.id }] : []),
    ]);

    // Número sem WhatsApp: repetir não adianta (antes ia para a fila, falhava de novo e os lembretes saíam "enviados" sem chegar).
    const waNoAccount = !whatsappSent && !!whatsappError && isPermanentRecipientError(whatsappError);
    if (waNoAccount && savedCoupon && !config.send_via_email) {
      await supabase.from('cashback_reminders').update({ status: 'skipped', error_message: 'Número sem WhatsApp' }).eq('coupon_id', savedCoupon.id).eq('status', 'pending');
    }

    // Queue failed messages for retry
    const waQueued = !whatsappSent && !waNoAccount && waRule.ok && !!config.send_via_whatsapp && !!payload.customer_phone && !!config.whatsapp_integration_id;
    const emQueued = !emailSent && emRule.ok && !!config.send_via_email && !!payload.customer_email && !!config.email_integration_id;
    if (waQueued) {
      const messageTemplate = config.message_template || 'Olá {{cliente_nome}}! 🎉 Obrigado pela sua compra! Use o cupom {{cupom}} e ganhe {{valor_cupom}} de desconto na próxima compra. Válido até {{validade}}.';
      const formattedMessage = messageTemplate
        .replace(/\{\{cliente_nome\}\}/g, payload.customer_name)
        .replace(/\{\{cliente_primeiro_nome\}\}/g, customerFirstName)
        .replace(/\{\{valor_cupom\}\}/g, formattedValorCupom)
        .replace(/\{\{cupom\}\}/g, couponCode)
        .replace(/\{\{validade\}\}/g, formattedValidade);
      
      await supabase.from('message_queue').insert({
        tenant_id: tenantId,
        channel: 'whatsapp',
        recipient: payload.customer_phone,
        message_content: formattedMessage,
        whatsapp_integration_id: config.whatsapp_integration_id,
        reference_type: 'cashback',
        reference_id: savedCoupon?.id,
        metadata: { coupon_code: couponCode, customer_name: payload.customer_name }
      });
      log.info(`[LI-CASHBACK] WhatsApp queued for retry`);
    }

    if (emQueued) {
      const emailSubject = (config.email_subject || 'Seu cupom de desconto!')
        .replace(/\{\{cliente_nome\}\}/g, payload.customer_name)
        .replace(/\{\{cupom\}\}/g, couponCode);
      const emailBodyText = (config.email_body_text || '')
        .replace(/\{\{cliente_nome\}\}/g, payload.customer_name)
        .replace(/\{\{valor_cupom\}\}/g, formattedValorCupom)
        .replace(/\{\{cupom\}\}/g, couponCode)
        .replace(/\{\{validade\}\}/g, formattedValidade);
      
      await supabase.from('message_queue').insert({
        tenant_id: tenantId,
        channel: 'email',
        recipient: payload.customer_email,
        message_content: emailBodyText,
        subject: emailSubject,
        html_content: config.email_body_html || undefined,
        email_integration_id: config.email_integration_id,
        reference_type: 'cashback',
        reference_id: savedCoupon?.id,
        metadata: { coupon_code: couponCode, customer_name: payload.customer_name }
      });
      log.info(`[LI-CASHBACK] Email queued for retry`);
    }

    // Log notification execution
    await supabase.from('cashback_executions').insert({
      config_id: config.id,
      coupon_id: savedCoupon?.id || null,
      order_id: String(payload.order_id),
      order_number: payload.order_number,
      coupon_code: couponCode,
      action_type: 'notification_sent',
      status: 'success',
      tokens_used: 0,
      tenant_id: tenantId,
      metadata: {
        whatsapp_sent: whatsappSent,
        whatsapp_error: whatsappError,
        email_sent: emailSent,
        email_error: emailError,
        queued_for_retry: waQueued || emQueued,
        whatsapp_no_account: waNoAccount
      }
    });

    return new Response(JSON.stringify({ 
      success: true,
      coupon_code: couponCode,
      discount_percentage: cashbackPercentage,
      discount_value: cashbackAmount,
      expires_at: expiresAt.toISOString(),
      reminders_scheduled: remindersToInsert.length,
      notifications: {
        whatsapp_sent: whatsappSent,
        email_sent: emailSent
      }
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  } catch (error: unknown) {
    if (error instanceof Response) return error;
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    log.error('Cashback error:', errorMessage);
    if (claimed && !released) { // falhou no meio: devolve o crédito para a fila (nova tentativa em 30 min, no máximo 5)
      await markRetry(createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!), claimed, errorMessage).catch(() => {});
    }
    return new Response(JSON.stringify({ 
      success: false, 
      error: errorMessage 
    }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
