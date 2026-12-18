import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { requireInternalAuth } from "../_shared/auth-guard.ts";
import { getRestrictedCorsHeaders } from "../_shared/cors.ts";
import { getCorrelationId, createLogger } from "../_shared/correlation.ts";
import { liAuthHeader } from "../_shared/li-auth.ts";
import { getAutomationConfig, optOutAutomation } from "../_shared/li-marketing.ts";
import { cartUrl, inQuietHours, nextDueStep, stepChannels, type FlowStep } from "../_shared/abandonment-render.ts";
import { shortLinkFor } from "../_shared/short-links.ts";
import { abandonmentKind, claimWhatsAppSlot, PACED_NOTE, releaseWhatsAppSlot } from "../_shared/whatsapp-pace.ts";
import { closeEmailSessions, sendEmailStep } from "./email-step.ts";
import { hasWhatsApp, loadWhatsAppInstance, sendWhatsAppStep } from "./whatsapp-step.ts";
import { issueStepCoupon, NO_COUPON } from "./coupon-step.ts";
import { canContact, recordTouches, REASON_TEXT, type TouchPurpose } from "../_shared/contact-policy.ts";
import { phoneForms } from "./person.ts";
import {
  MAX_EMAILS_PER_RUN, MAX_WHATSAPP_PER_RUN, timeLeft,
  type Candidate, type Channel, type Ctx, type Flow, type Kind, type SendOutcome, type Supabase,
} from "./types.ts";

const BUDGET_MS = 85_000;
/** Abandono gravado nos últimos segundos antes da conferência de compra fica para a próxima rodada (commit da captura em andamento). */
const CAPTURE_MARGIN_MS = 10_000;
/** Mesma pessoa com outro abandono: no máximo 1 mensagem de recuperação neste intervalo. */
const OTHER_ABANDON_GAP_MS = 20 * 3_600_000;
const SUPPRESSION_REASONS = ["unsubscribed", "bounced", "complained", "invalid", "blocked"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Cron (1 min): para cada fluxo LIGADO, envia a próxima etapa (e-mail e/ou WhatsApp) dos abandonos já capturados.
 * Só atende abandonos ocorridos depois de o fluxo ser ligado. Idempotente: cada etapa+canal tem um registro único
 * (abandonment_flow_sends) reservado ANTES do envio, então rodadas simultâneas nunca enviam duas vezes.
 */
Deno.serve(async (req) => {
  const corsHeaders = getRestrictedCorsHeaders(req);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const log = createLogger("abandonment-processor", getCorrelationId(req));

  let ctx: Ctx | null = null;
  try {
    await requireInternalAuth(req);
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabase = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const run: Ctx = { supabase, supabaseUrl, log, deadline: Date.now() + BUDGET_MS, sent: { email: 0, whatsapp: 0 }, campaigns: new Map(), email: new Map() };
    ctx = run; // o finally fecha as sessões de e-mail

    // "quem comprou sai do fluxo" (refresh_abandonment_recovery) roda em cada fluxo, logo antes de buscar os candidatos (processFlow)
    const { data: flows, error } = await supabase.from("abandonment_flows").select("*").eq("enabled", true);
    if (error) throw error;

    const summary: Record<string, unknown>[] = [];
    for (const flow of (flows ?? []) as Flow[]) {
      if (timeLeft(run) < 10_000) break;
      try { summary.push(await processFlow(run, flow)); }
      catch (e) { log.error(`[ABANDON] fluxo ${flow.kind}: ${(e as Error).message}`); summary.push({ kind: flow.kind, error: (e as Error).message }); }
    }
    return json({ success: true, sent: run.sent, flows: summary });
  } catch (error: unknown) {
    if (error instanceof Response) return error;
    log.error("[ABANDON]", error);
    return json({ success: false, error: (error as Error)?.message ?? "erro" }, 500);
  } finally {
    if (ctx) await closeEmailSessions(ctx);
  }
});

interface SendRow { abandonment_id: string; step_id: string; channel: Channel; status: string; sent_at: string | null }

async function suppressedSet(supabase: Supabase, tenantId: string, emails: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < emails.length; i += 200) {
    const { data } = await supabase.from("email_suppression_list").select("email").eq("tenant_id", tenantId).in("reason", SUPPRESSION_REASONS).in("email", emails.slice(i, i + 200));
    for (const r of data ?? []) out.add(String(r.email).toLowerCase());
  }
  return out;
}

/** Outros abandonos da mesma pessoa (e-mail OU telefone em qualquer formato), de qualquer tipo. */
async function samePersonAbandons(supabase: Supabase, flow: Flow, cand: Candidate): Promise<{ id: string; kind: Kind }[]> {
  const conds: string[] = [];
  if (cand.recipient_email) conds.push(`recipient_email.eq.${JSON.stringify(cand.recipient_email)}`);
  for (const v of phoneForms(cand.recipient_phone)) conds.push(`recipient_phone.eq.${JSON.stringify(v)}`);
  if (!conds.length) return [];
  const { data } = await supabase.from("li_abandonment_campaigns").select("id, kind").eq("tenant_id", flow.tenant_id).or(conds.join(",")).neq("id", cand.id).limit(50);
  return (data ?? []) as { id: string; kind: Kind }[];
}

/** Hora da última mensagem de recuperação enviada entre estes abandonos (ou null). */
async function lastSentAt(supabase: Supabase, ids: string[]): Promise<number | null> {
  if (!ids.length) return null;
  const { data } = await supabase.from("abandonment_flow_sends").select("sent_at").in("abandonment_id", ids).eq("status", "sent")
    .not("sent_at", "is", null).order("sent_at", { ascending: false }).limit(1).maybeSingle();
  return data?.sent_at ? Date.parse(data.sent_at as string) : null;
}

/**
 * Mesma pessoa em outro abandono: "exclude" = sai do fluxo (carência do fluxo; navegação sai quando carrinho/pedido já falou com ela),
 * "defer" = espera (outro carrinho/pedido mandou mensagem há menos de 20 h), null = pode enviar.
 */
async function personConflict(supabase: Supabase, flow: Flow, cand: Candidate, firstStep: boolean): Promise<"exclude" | "defer" | null> {
  const others = await samePersonAbandons(supabase, flow, cand);
  if (!others.length) return null;
  const now = Date.now();
  const ofKinds = (kinds: Kind[]) => others.filter((o) => kinds.includes(o.kind)).map((o) => o.id);
  // carência: antes da 1ª etapa; na navegação vale em toda etapa (carrinho/pedido têm mais intenção e assumem a conversa)
  if (flow.cooldown_days > 0 && (firstStep || flow.kind === "browse")) {
    const last = await lastSentAt(supabase, ofKinds(flow.kind === "browse" ? ["browse", "cart", "order"] : [flow.kind]));
    if (last != null && now - last < flow.cooldown_days * 86_400_000) return "exclude";
  }
  // no máximo 1 mensagem de recuperação a cada 20 h por pessoa (navegação cede a tudo; carrinho/pedido não esperam a navegação)
  const last = await lastSentAt(supabase, ofKinds(flow.kind === "browse" ? ["browse", "cart", "order", "welcome"] : ["cart", "order"]));
  return last != null && now - last < OTHER_ABANDON_GAP_MS ? "defer" : null;
}

async function processFlow(ctx: Ctx, flow: Flow): Promise<Record<string, unknown>> {
  const { supabase, log } = ctx;
  const stats = { kind: flow.kind, candidates: 0, email: 0, whatsapp: 0, skipped: 0, failed: 0, note: "" };
  const steps = (Array.isArray(flow.steps) ? flow.steps : []) as FlowStep[];
  if (!steps.some((s) => stepChannels(s).length)) return { ...stats, note: "sem etapas configuradas" };

  const { data: li } = await supabase.from("integrations").select("id, api_key, metadata").eq("tenant_id", flow.tenant_id).eq("type", "loja_integrada").eq("status", "connected").limit(1).maybeSingle();
  const storeUrl = (li?.metadata as { store_url?: string } | null)?.store_url;
  const shortBase = (li?.metadata as { short_link_base?: string } | null)?.short_link_base ?? null;
  if (!li || !storeUrl) return { ...stats, note: "informe o endereço da loja em Integrações para montar os links" };
  if (inQuietHours(new Date(), flow.quiet_start, flow.quiet_end)) return { ...stats, note: "janela de silêncio" };

  // reservas que ficaram penduradas (queda no meio do envio) viram falha: nunca reenviamos algo que pode ter saído
  await supabase.from("abandonment_flow_sends").update({ status: "failed", reason: "interrompido durante o envio" }).eq("tenant_id", flow.tenant_id).eq("status", "sending").lt("created_at", new Date(Date.now() - 15 * 60_000).toISOString());

  // quem comprou sai do fluxo antes de qualquer envio (recuperado depois do abandono ou comprou nos N dias antes).
  // A conferência roda AQUI, logo antes de buscar os candidatos, e só entram abandonos gravados antes dela: a captura grava o carrinho
  // e a 1ª etapa (60 min, igual à regra da loja) saía segundos depois, antes de alguém conferir se a pessoa já tinha comprado.
  const checkedAt = Date.now();
  const { error: refreshErr } = await supabase.rpc("refresh_abandonment_recovery");
  if (refreshErr) return { ...stats, note: `conferência de compra falhou: ${refreshErr.message}` };
  const capturedBefore = new Date(checkedAt - CAPTURE_MARGIN_MS).toISOString();

  const since = new Date(Math.max(flow.enabled_at ? Date.parse(flow.enabled_at) : Date.now(), Date.now() - flow.max_event_age_hours * 3_600_000)).toISOString();
  let query = supabase.from("li_abandonment_campaigns")
    .select("id, tenant_id, integration_id, kind, automation_id, value, items, recipient_email, recipient_name, recipient_phone, event_at, native_optout_at, released_at")
    .eq("tenant_id", flow.tenant_id).eq("kind", flow.kind).eq("flow_status", "open").is("gone_at", null).lt("captured_at", capturedBefore)
    // corte por data OU liberado à mão na tela (release_abandonment)
    .or(`event_at.gte.${since},released_at.not.is.null`).order("event_at", { ascending: true }).limit(300);
  if (flow.kind !== "browse" && flow.kind !== "welcome" && flow.min_value > 0) query = query.gte("value", flow.min_value);
  const { data: cands } = await query;
  const firstDelayMs = Math.min(...steps.map((s) => s.delay_minutes)) * 60_000;
  const candidates = ((cands ?? []) as Candidate[])
    .filter((c) => !!(c.recipient_email || c.recipient_phone))
    // liberado: as etapas contam a partir da liberação (1a etapa na hora, as outras no intervalo normal), não do abandono antigo
    .map((c) => c.released_at ? { ...c, event_at: new Date(Math.max(Date.parse(c.event_at), Date.parse(c.released_at) - firstDelayMs)).toISOString() } : c);
  stats.candidates = candidates.length;
  if (!candidates.length) return stats;

  const { data: sendRows } = await supabase.from("abandonment_flow_sends").select("abandonment_id, step_id, channel, status, sent_at").in("abandonment_id", candidates.map((c) => c.id));
  const byCand = new Map<string, SendRow[]>();
  for (const r of (sendRows ?? []) as SendRow[]) byCand.set(r.abandonment_id, [...(byCand.get(r.abandonment_id) ?? []), r]);

  const suppressed = await suppressedSet(supabase, flow.tenant_id, [...new Set(candidates.map((c) => c.recipient_email).filter((e): e is string => !!e))]);
  const wantsWhatsApp = steps.some((s) => s.whatsapp?.enabled);
  const instance = wantsWhatsApp && flow.whatsapp_integration_id ? await loadWhatsAppInstance(ctx, flow.whatsapp_integration_id) : null;
  const liAuth = li.api_key ? liAuthHeader(li.api_key) : null;
  let storeId: number | null = null;
  let waPaced = false; // o número não deu a vez nesta rodada: os outros carrinhos esperam a próxima

  for (const cand of candidates) {
    if (timeLeft(ctx) < 8_000) break;
    if (ctx.sent.email >= MAX_EMAILS_PER_RUN && ctx.sent.whatsapp >= MAX_WHATSAPP_PER_RUN) break;

    // retira a pessoa da automação nativa da loja (evita receber duas vezes sem desligar a nativa para todo mundo)
    if (flow.opt_out_native && liAuth && cand.recipient_email && !cand.native_optout_at) {
      try {
        storeId ??= (await getAutomationConfig(liAuth)).storeId;
        await optOutAutomation(liAuth, cand.recipient_email, storeId, cand.automation_id);
        await supabase.from("li_abandonment_campaigns").update({ native_optout_at: new Date().toISOString() }).eq("id", cand.id);
      } catch (e) { log.warn?.(`[ABANDON] opt-out nativo falhou: ${(e as Error).message}`); }
    }

    const rows = byCand.get(cand.id) ?? [];
    const done = new Set(rows.map((r) => `${r.step_id}:${r.channel}`));
    const sentTimes = rows.filter((r) => r.status === "sent" && r.sent_at).map((r) => Date.parse(r.sent_at!));
    const step = nextDueStep(steps, Date.parse(cand.event_at), Date.now(), done, sentTimes.length ? Math.max(...sentTimes) : null);
    if (!step) {
      const allDone = steps.every((s) => stepChannels(s).every((c) => done.has(`${s.id}:${c}`)));
      if (allDone && rows.length) await supabase.from("li_abandonment_campaigns").update({ flow_status: "done" }).eq("id", cand.id);
      continue;
    }
    const conflict = await personConflict(supabase, flow, cand, rows.length === 0);
    if (conflict === "exclude") {
      await supabase.from("li_abandonment_campaigns").update({ flow_status: "excluded", excluded_reason: "recent_contact" }).eq("id", cand.id);
      stats.skipped++;
      continue;
    }
    if (conflict === "defer") { stats.note = "adiado: a pessoa recebeu mensagem de outro abandono há pouco"; continue; }

    const pending = stepChannels(step).filter((c) => !done.has(`${step.id}:${c}`));
    const purpose: TouchPurpose = flow.kind === "welcome" ? "welcome" : "recovery";
    const record = async (channel: Channel, status: "skipped" | "failed" | "sent", extra: Record<string, unknown> = {}) => {
      await supabase.from("abandonment_flow_sends").upsert(
        { tenant_id: flow.tenant_id, abandonment_id: cand.id, kind: flow.kind, step_id: step.id, channel, status, sent_at: status === "sent" ? new Date().toISOString() : null, ...extra },
        { onConflict: "abandonment_id,step_id,channel", ignoreDuplicates: true },
      );
    };

    // canais que realmente vão sair agora (o resto vira "pulado" com o motivo, e a sequência segue)
    const willSend: Channel[] = [];
    for (const channel of pending) {
      if (channel === "email") {
        if (!cand.recipient_email) { await record("email", "skipped", { reason: "sem e-mail" }); stats.skipped++; continue; }
        if (suppressed.has(cand.recipient_email)) { await record("email", "skipped", { reason: "e-mail na lista de supressão" }); stats.skipped++; continue; }
        if (ctx.sent.email >= MAX_EMAILS_PER_RUN) continue;
      } else {
        if (!cand.recipient_phone) { await record("whatsapp", "skipped", { reason: "sem telefone" }); stats.skipped++; continue; }
        if (!instance) {
          // número do fluxo desconectado (caiu/deslogou): a etapa ESPERA reconectar em vez de ser pulada (15/12/2026 a UseChronic
          // perdeu etapas assim); o carrinho sai da fila sozinho depois de max_event_age_hours. Sem número escolhido no fluxo = pula.
          if (flow.whatsapp_integration_id) { stats.note = "aguardando: WhatsApp do fluxo desconectado"; continue; }
          await record("whatsapp", "skipped", { reason: "WhatsApp do fluxo não está conectado" }); stats.skipped++; continue;
        }
        if (ctx.sent.whatsapp >= MAX_WHATSAPP_PER_RUN) continue;
        if (waPaced) { stats.note = PACED_NOTE; continue; }
      }
      // regra única de contato (supressão, telefone bloqueado, limite diário por pessoa): bloqueio permanente pula o canal; temporário adia a etapa
      const rule = await canContact(supabase, flow.tenant_id, channel === "email" ? { email: cand.recipient_email } : { phone: cand.recipient_phone }, purpose);
      if (!rule.ok) {
        if (rule.permanent) { await record(channel, "skipped", { reason: REASON_TEXT[rule.reason] ?? rule.reason }); stats.skipped++; }
        else stats.note = `adiado: ${REASON_TEXT[rule.reason] ?? rule.reason}`;
        continue;
      }
      // número sem WhatsApp: pula ANTES de criar o cupom (senão o cupom fica criado na loja sem uso)
      if (channel === "whatsapp" && await hasWhatsApp(instance!, cand.recipient_phone!) === false) {
        await record("whatsapp", "skipped", { reason: "número sem WhatsApp" }); stats.skipped++; continue;
      }
      // ritmo por número (todas as automações somadas): sem a vez, a etapa espera a próxima rodada (nada é gravado)
      if (channel === "whatsapp" && !(await claimWhatsAppSlot(supabase, instance, abandonmentKind(flow.kind)))) { waPaced = true; stats.note = PACED_NOTE; continue; }
      willSend.push(channel);
    }
    if (!willSend.length) continue;

    // link curto do carrinho (domínio curto da loja); sem ele, vai o link longo
    cand.cart_link = await shortLinkFor(supabase, { tenantId: flow.tenant_id, seed: cand.id, target: cartUrl(storeUrl, cand.items ?? []), fallback: cartUrl(storeUrl), base: shortBase });

    // a vez do WhatsApp foi pega acima: se a etapa parar antes de enviar (cupom recusado, outra rodada já reservou), devolve
    const giveBackSlot = () => releaseWhatsAppSlot(supabase, instance, abandonmentKind(flow.kind));
    const issued = await issueStepCoupon(ctx, flow, step, cand);
    if (issued.error) {
      if (willSend.includes("whatsapp")) await giveBackSlot();
      for (const channel of willSend) await record(channel, "failed", { reason: issued.error.slice(0, 300) });
      stats.failed += willSend.length;
      if (issued.abort) break;
      continue;
    }

    for (const channel of willSend) {
      // reserva o envio: se outra rodada já reservou, não envia
      const { data: claimed } = await supabase.from("abandonment_flow_sends")
        .upsert({ tenant_id: flow.tenant_id, abandonment_id: cand.id, kind: flow.kind, step_id: step.id, channel, status: "sending" }, { onConflict: "abandonment_id,step_id,channel", ignoreDuplicates: true })
        .select("id").maybeSingle();
      if (!claimed) { if (channel === "whatsapp") await giveBackSlot(); continue; }

      const outcome: SendOutcome & { flowCampaignId?: string } = channel === "email"
        ? await sendEmailStep(ctx, flow, step, cand, storeUrl, issued.coupon ?? NO_COUPON)
        : await sendWhatsAppStep(ctx, flow, step, cand, storeUrl, instance!, issued.coupon ?? NO_COUPON);

      if (outcome.abort && !outcome.ok) {
        // problema geral (login SMTP, tokens, Evolution): devolve a reserva e para este fluxo até corrigirem
        await supabase.from("abandonment_flow_sends").delete().eq("id", claimed.id);
        log.error(`[ABANDON] ${flow.kind}/${channel} interrompido: ${outcome.error}`);
        stats.note = outcome.error ?? "interrompido";
        return stats;
      }
      await supabase.from("abandonment_flow_sends").update({
        status: outcome.ok ? "sent" : "failed", reason: outcome.ok ? null : (outcome.error ?? "falha").slice(0, 300),
        coupon_code: outcome.coupon ?? null, flow_campaign_id: outcome.flowCampaignId ?? null, sent_at: outcome.ok ? new Date().toISOString() : null,
      }).eq("id", claimed.id);
      if (outcome.ok) {
        stats[channel]++; ctx.sent[channel]++;
        await recordTouches(supabase, flow.tenant_id, [{ target: { email: cand.recipient_email, phone: cand.recipient_phone }, channel, purpose, ref: outcome.flowCampaignId ?? flow.kind }]);
      } else stats.failed++;
      if (channel === "whatsapp") await sleep(4_000); // espaça as mensagens (proteção contra bloqueio do número)
    }
  }
  return stats;
}
