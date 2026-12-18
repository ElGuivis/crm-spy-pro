// Imprimir etiquetas 10x15 (menu Envios). AUTHENTICATED: requireUserAuth + permissão do módulo de vendas.
// Body:
//   { action: "list" }  → etiquetas prontas (Enviali `billed` + Melhor Envio pago e não postado) com a marca de já impressa
//   { action: "file", provider, integrationId, id, kind: "label"|"dace" } → o PDF (application/pdf), só repassado
//   { action: "mark", items: [{ provider, id, integrationId, orderNumber }] } → registra a impressão do lote
// A tela junta os PDFs no navegador (etiqueta + DACE por pedido, tudo em 10x15); o servidor não monta nada (limite de CPU).
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { requireUserAuth } from "../_shared/auth-guard.ts";
import { getRestrictedCorsHeaders } from "../_shared/cors.ts";
import { createLogger, getCorrelationId } from "../_shared/correlation.ts";
import { isValidLabelId, sortLabels, type LabelProvider, type ReadyLabel } from "./labels.ts";
import {
  envialiFile, LabelFileError, listEnviali, listMelhorEnvio, loadIntegrations, melhorEnvioFile, type FileKind, type SourceStatus,
} from "./sources.ts";

type Body =
  | { action: "list" }
  | { action: "file"; provider?: string; integrationId?: string; id?: string; kind?: string }
  | { action: "mark"; items?: unknown };

const isProvider = (v: unknown): v is LabelProvider => v === "enviali" || v === "melhor_envio";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const cors = getRestrictedCorsHeaders(req);
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "Método não permitido" }, 405);
  const log = createLogger("shipping-labels", getCorrelationId(req));

  try {
    const { tenantId, userId } = await requireUserAuth(req);
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    // etiqueta tem nome e endereço do cliente: mesma permissão da tela Envios
    const { data: allowed } = await supabase.rpc("has_module_permission", { _user_id: userId, _module: "sales", _require_edit: false });
    if (allowed !== true) return json({ error: "Sem permissão para Envios" }, 403);

    const body = await req.json().catch(() => ({})) as Body;
    if (body.action === "list") return json(await listAll(supabase, tenantId, log));
    if (body.action === "mark") return json(await markPrinted(supabase, tenantId, userId, body.items));
    if (body.action === "file") {
      const { provider, integrationId, id, kind } = body;
      if (!isProvider(provider) || typeof id !== "string" || !isValidLabelId(provider, id) || (kind !== "label" && kind !== "dace")) {
        return json({ error: "Pedido inválido" }, 400);
      }
      const integrations = await loadIntegrations(supabase, tenantId);
      const integ = integrations.find((i) => i.id === integrationId && i.type === (provider === "enviali" ? "loja_integrada" : "melhor_envio"));
      if (!integ) return json({ error: "Integração não encontrada" }, 404);
      try {
        const bytes = provider === "enviali"
          ? await envialiFile(integ, id, kind as FileKind)
          : await melhorEnvioFile(supabase, tenantId, id, kind as FileKind);
        return new Response(bytes, { headers: { ...cors, "Content-Type": "application/pdf", "Cache-Control": "no-store" } });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        log.warn(`[LABELS] ${provider} ${id} ${kind}: ${msg}`);
        return json({ error: msg }, e instanceof LabelFileError ? e.status : 502);
      }
    }
    return json({ error: "Ação desconhecida" }, 400);
  } catch (err) {
    if (err instanceof Response) return err;
    const message = err instanceof Error ? err.message : "Erro desconhecido";
    log.error("[LABELS]", message);
    return json({ error: message }, 500);
  }
});

async function listAll(supabase: SupabaseClient, tenantId: string, log: ReturnType<typeof createLogger>) {
  const integrations = await loadIntegrations(supabase, tenantId);
  const sources: SourceStatus[] = [];
  const labels: ReadyLabel[] = [];
  await Promise.all(integrations.map(async (integ) => {
    const provider: LabelProvider = integ.type === "loja_integrada" ? "enviali" : "melhor_envio";
    // loja sem token (ou ME desconectado) não entra na lista nem vira erro
    if (provider === "enviali" && !integ.api_key) return;
    if (provider === "melhor_envio" && integ.status !== "connected") return;
    const name = integ.name ?? (provider === "enviali" ? "Loja Integrada" : "Melhor Envio");
    try {
      const found = provider === "enviali" ? await listEnviali(integ) : await listMelhorEnvio(supabase, tenantId, integ);
      labels.push(...found.labels);
      sources.push({ provider, integrationId: integ.id, name, ok: true, warning: found.warning });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      log.warn(`[LABELS] lista ${provider} ${integ.id}: ${error}`);
      sources.push({ provider, integrationId: integ.id, name, ok: false, error });
    }
  }));

  if (labels.length) {
    const { data: prints } = await supabase.from("shipping_label_prints").select("provider, external_id, last_printed_at, print_count")
      .eq("tenant_id", tenantId).in("external_id", labels.map((l) => l.id));
    const byKey = new Map((prints ?? []).map((p) => [`${p.provider}:${p.external_id}`, p]));
    for (const l of labels) {
      const p = byKey.get(`${l.provider}:${l.id}`);
      if (p) { l.printedAt = p.last_printed_at as string; l.printCount = p.print_count as number; }
    }
  }
  return { labels: sortLabels(labels), sources };
}

async function markPrinted(supabase: SupabaseClient, tenantId: string, userId: string, items: unknown) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 200) return { marked: 0 };
  const rows = items.flatMap((raw) => {
    const it = (raw ?? {}) as Record<string, unknown>;
    if (!isProvider(it.provider) || typeof it.id !== "string" || !isValidLabelId(it.provider, it.id)) return [];
    return [{
      provider: it.provider,
      external_id: it.id,
      integration_id: typeof it.integrationId === "string" && UUID_RE.test(it.integrationId) ? it.integrationId : null,
      order_number: typeof it.orderNumber === "string" ? it.orderNumber.slice(0, 40) : null,
    }];
  });
  if (!rows.length) return { marked: 0 };
  const { data, error } = await supabase.rpc("mark_shipping_labels_printed", { p_tenant_id: tenantId, p_user_id: userId, p_items: rows });
  if (error) throw new Error(`registro de impressão: ${error.message}`);
  return { marked: data as number };
}
