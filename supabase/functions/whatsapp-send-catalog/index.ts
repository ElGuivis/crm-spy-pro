import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { formatPhoneNumber } from "../_shared/whatsapp-sender.ts";
import { requireUserAuth, assertTenantMatch } from "../_shared/auth-guard.ts";
import { requireResource } from "../_shared/resource-guard.ts";
import { getRestrictedCorsHeaders } from "../_shared/cors.ts";
import { getCorrelationId, createLogger } from "../_shared/correlation.ts";
import { pickCatalogImages } from "../_shared/catalog-images.ts";
import { encodeBase64 } from "https://deno.land/std@0.224.0/encoding/base64.ts";
import { buildCollageJpeg } from "../_shared/catalog-collage.ts";
import { describeMedia, sendCatalogMedia } from "./evolution.ts";
import { resolveTarget, TargetError } from "./target.ts";
import { createCatalogPacer } from "./pace.ts";
import { deleteCollage, recordCatalogExtra, recordCatalogMessage, storeCollage, touchConversation } from "./record.ts";
import { runCatalogSend, type RunProduct } from "./run.ts";

/**
 * Catálogo pelo WhatsApp (fotos + legenda), pedido pelo atendente na conversa ou no menu Catálogo.
 * Corpo: { tenant_id, integration_id (loja do catálogo), products[], include_name, include_price, include_sizes, include_code,
 *          photo_layout: 'collage'|'separate', conversation_id? (conversa: número e telefone vêm dela),
 *          phone + whatsapp_integration_id? (menu), sender_name? }
 * Resposta 200: { sent, failed, skipped, images_sent, collages, token_cost, results[], fatal?, resolved_phone?, whatsapp_number }
 * Erro antes de enviar (nada cobrado): { error (texto para a tela), code, numbers? } com 400/402/403/409.
 * Permissão (18/12/2026): conversa = módulo "conversations" (Atendimentos); menu Catálogo = módulo "products" (a rota
 * /catalogo-whatsapp). Sem permissão = 403 FORBIDDEN antes de qualquer envio ou cobrança.
 * Envio em chamadas pequenas (o navegador manda 1 produto com colagem por chamada: limite de ~3 s de CPU do runtime).
 */

const MAX_PRODUCTS_PER_CALL = 20;
const PRODUCT_BUDGET_MS = 95_000;  // não começa produto novo depois disso (envio de mídia tem até 35 s)
const EXTRAS_BUDGET_MS = 110_000;  // nem foto extra; o runtime derruba a chamada por volta de 150 s
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Body {
  tenant_id?: string;
  integration_id?: string;
  phone?: string;
  conversation_id?: string;
  whatsapp_integration_id?: string;
  /** nome do produto na legenda (padrão: sim). Tudo desligado = foto sem legenda */
  include_name?: boolean;
  include_price?: boolean;
  include_sizes?: boolean;
  /** legado: a tela do menu chamava de "estoque" e não era usado; agora liga os tamanhos */
  include_stock?: boolean;
  include_code?: boolean;
  photo_layout?: "collage" | "separate";
  sender_name?: string;
  products?: unknown;
}

Deno.serve(async (req) => {
  const corsHeaders = getRestrictedCorsHeaders(req);
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  const log = createLogger("whatsapp-send-catalog", getCorrelationId(req));
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const { tenantId, userId } = await requireUserAuth(req);
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabase = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const body = (await req.json().catch(() => ({}))) as Body;
    assertTenantMatch(tenantId, body.tenant_id, req);
    const moduleName = body.conversation_id ? "conversations" : "products";
    const { data: allowed } = await supabase.rpc("has_module_permission", { _user_id: userId, _module: moduleName, _require_edit: false });
    if (allowed !== true) {
      return json({ error: "Você não tem permissão para enviar o catálogo pelo WhatsApp. Peça ao administrador da loja.", code: "FORBIDDEN" }, 403);
    }
    const rawProducts = Array.isArray(body.products) ? body.products as Record<string, unknown>[] : [];
    if (!body.tenant_id || !rawProducts.length) return json({ error: "Nenhum produto para enviar.", code: "MISSING_FIELDS" }, 400);
    if (rawProducts.length > MAX_PRODUCTS_PER_CALL) return json({ error: "Produtos demais numa chamada.", code: "TOO_MANY_PRODUCTS" }, 400);
    for (const id of [body.conversation_id, body.whatsapp_integration_id, body.integration_id]) {
      if (id && !UUID.test(id)) return json({ error: "Identificador inválido.", code: "BAD_ID" }, 400);
    }
    if (body.integration_id) await requireResource(supabase, "integrations", body.integration_id, tenantId, req);

    // Número da loja e telefone do cliente (na conversa: os dela). Número caído/ausente responde aqui, sem cobrar nada.
    const target = await resolveTarget(supabase, tenantId, {
      conversationId: body.conversation_id, whatsappIntegrationId: body.whatsapp_integration_id, phone: body.phone,
    });

    const { data: hasTokens } = await supabase.rpc("has_enough_tokens", { _tenant_id: tenantId, _amount: rawProducts.length });
    if (!hasTokens) {
      return json({ error: `Saldo de tokens insuficiente: o envio custa ${rawProducts.length} token(s) (1 por produto).`, code: "INSUFFICIENT_TOKENS" }, 402);
    }

    const phoneInfo = formatPhoneNumber(target.phone);
    const evo = {
      baseUrl: (Deno.env.get("EVOLUTION_API_URL") ?? "").replace(/\/$/, ""),
      apiKey: Deno.env.get("EVOLUTION_API_KEY") ?? "",
      instance: target.instance,
    };
    if (!evo.baseUrl || !evo.apiKey) return json({ error: "WhatsApp não configurado no servidor.", code: "SERVER_NOT_CONFIGURED" }, 500);

    const products: RunProduct[] = rawProducts.map((p) => ({
      id: String(p.id ?? ""), name: p.name, price: p.price, sizes: p.sizes, sku: p.sku, source: p.source,
      images: pickCatalogImages({ image_url: p.image_url as string | null, image_urls: p.image_urls }, { storageOrigin: supabaseUrl }),
    }));
    const agentName = (typeof body.sender_name === "string" && body.sender_name.trim().slice(0, 80)) || "Atendente";
    const startedAt = Date.now();
    let recordErrors = 0;
    // colagem do produto atual (o laço é sequencial): depois de enviada, vai para o histórico no lugar da 1ª foto
    let lastCollage: { key: string; jpeg: Uint8Array } | null = null;
    const conv = target.conversation;
    const pacer = createCatalogPacer(supabase, target.instance);

    const run = await runCatalogSend({
      products,
      number: phoneInfo.isLid ? `${phoneInfo.number}@lid` : phoneInfo.number,
      isLid: phoneInfo.isLid,
      useCollage: body.photo_layout !== "separate",
      caption: {
        includeName: body.include_name !== false,
        includePrice: body.include_price !== false,
        includeSizes: body.include_sizes ?? body.include_stock ?? false,
        includeCode: body.include_code === true,
      },
      productDeadline: startedAt + PRODUCT_BUDGET_MS,
      extrasDeadline: startedAt + EXTRAS_BUDGET_MS,
    }, {
      send: async (number, media, caption, isBase64) => {
        const r = await sendCatalogMedia(evo, number, media, caption, isBase64);
        if (!r.ok) log.error(`[CATALOG] ❌ ${target.numberName}: ${describeMedia(media, isBase64)} → ${r.kind}: ${r.detail}`);
        return r;
      },
      buildCollage: async (urls) => {
        const jpeg = await buildCollageJpeg(urls, supabaseUrl);
        lastCollage = { key: urls.join("\n"), jpeg };
        return encodeBase64(jpeg);
      },
      waitTurn: (deadline) => pacer.waitTurn(deadline),
      afterSend: async () => {
        const err = await pacer.afterSend();
        if (err) log.warn(`[CATALOG] ritmo não registrado: ${err}`);
      },
      // cobra na hora: se a chamada cair depois (limite de CPU, reinício), o que saiu já está pago
      charge: async (p) => {
        const name = typeof p.name === "string" ? p.name.trim().slice(0, 80) : "";
        const { data, error } = await supabase.rpc("deduct_tokens", {
          _tenant_id: tenantId,
          _amount: 1,
          _type: "whatsapp_catalog",
          _description: `Catálogo WhatsApp: ${name || "produto"} (${p.images.length} foto(s))`,
          _reference_id: body.integration_id ?? target.whatsappIntegrationId,
        });
        if (error) { log.error(`[CATALOG] token não descontado (${p.id}): ${error.message}`); return null; }
        if (data !== true) log.error(`[CATALOG] saldo acabou no meio do envio (${p.id} saiu sem cobrar)`);
        return data === true;
      },
      onProductSent: async (p, info) => {
        const collage = info.layout === "collage" && lastCollage?.key === p.images.join("\n") ? lastCollage.jpeg : null;
        lastCollage = null;
        if (!conv) return false;
        let media = info.mainPhoto;
        let storedPath: string | null = null;
        if (collage) {
          const stored = await storeCollage(supabase, tenantId, conv.id, collage);
          if (stored.path) { media = stored.path; storedPath = stored.path; }
          else log.warn(`[CATALOG] colagem não guardada (${p.id}), histórico com a 1ª foto: ${stored.error}`);
        }
        const err = await recordCatalogMessage(supabase, {
          conversationId: conv.id, tenantId, userId, agentName, caption: info.caption, mainPhoto: media,
          providerMessageId: info.messageId, product: { id: p.id, source: typeof p.source === "string" ? p.source : null },
          photos: p.images.length, layout: info.layout,
        });
        if (err) {
          recordErrors++;
          log.error(`[CATALOG] histórico não gravado (${p.id}): ${err}`);
          // a colagem guardada ficou sem mensagem dona: apaga (sem quebrar o envio, que já saiu)
          if (storedPath) {
            const delErr = await deleteCollage(supabase, storedPath);
            if (delErr) log.warn(`[CATALOG] colagem órfã não apagada (${storedPath}): ${delErr}`);
          }
        }
        return !err;
      },
      onExtraSent: async (p, photo, messageId) => {
        if (!conv) return;
        const err = await recordCatalogExtra(supabase, {
          conversationId: conv.id, tenantId, userId, agentName, photo, providerMessageId: messageId, productId: p.id,
        });
        if (err) log.warn(`[CATALOG] foto extra sem histórico (${p.id}): ${err}`);
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      now: () => Date.now(),
      log: (msg) => log.warn(`[CATALOG] ${msg}`),
    });

    if (run.sent > 0 && conv) {
      const err = await touchConversation(supabase, conv, userId);
      if (err) log.warn(`[CATALOG] conversa não atualizada: ${err}`);
    }
    log.info(`[CATALOG] ${target.numberName}: ${run.sent} enviado(s), ${run.failed} falha(s), ${run.skipped} pulado(s)` +
      `${run.fatal ? `, parou: ${run.fatal.code}` : ""}${recordErrors ? `, ${recordErrors} sem histórico` : ""} em ${Date.now() - startedAt} ms`);

    return json({
      sent: run.sent, failed: run.failed, skipped: run.skipped, images_sent: run.imagesSent, collages: run.collages,
      token_cost: run.charged, results: run.results,
      ...(run.fatal ? { fatal: run.fatal } : {}),
      ...(run.resolvedNumber && !target.conversation ? { resolved_phone: run.resolvedNumber } : {}),
      whatsapp_number: { id: target.whatsappIntegrationId, name: target.numberName },
    });
  } catch (error) {
    if (error instanceof Response) return error;
    if (error instanceof TargetError) return json({ error: error.message, code: error.code, ...error.extra }, error.status);
    log.error("[CATALOG] Error:", error);
    return json({ error: "Erro inesperado ao enviar o catálogo.", code: "INTERNAL" }, 500);
  }
});
