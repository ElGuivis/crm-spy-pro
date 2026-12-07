// Cron (6 h): lê no GA4 de onde veio a visita de cada compra (transactionId = número do pedido da Loja Integrada) e guarda
// em `ga4_order_sources`. A aba "Origem das vendas" (`get_sales_origin`) usa isso como pista "provável" quando o pedido
// não tem cupom do CRM, etiqueta de link nem mensagem nossa antes. Só LÊ o GA4 e só para a loja dona da propriedade
// (GA4_TENANT_ID). Body opcional: { "days": 1-90 } (padrão 10; o GA4 leva até 48 h para mostrar uma compra).
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { requireInternalAuth } from "../_shared/auth-guard.ts";
import { publicCorsHeaders as corsHeaders } from "../_shared/cors.ts";
import { createLogger, getCorrelationId } from "../_shared/correlation.ts";
import { loadGa4Config, runGa4Report } from "../_shared/ga4-api.ts";
import { GA4_ORDER_DIMENSIONS, pickPurchaseRows } from "./rows.ts";

const DEFAULT_DAYS = 10;
const MAX_DAYS = 90;
const CHUNK = 500;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const log = createLogger("ga4-order-sources", getCorrelationId(req));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    requireInternalAuth(req);
    const cfg = loadGa4Config();
    if (!cfg) return json({ configured: false });

    const body = await req.json().catch(() => ({})) as { days?: unknown };
    const days = Math.min(MAX_DAYS, Math.max(1, Math.floor(Number(body.days) || DEFAULT_DAYS)));
    const report = await runGa4Report(cfg, {
      dateRanges: [{ startDate: `${days}daysAgo`, endDate: "today" }],
      dimensions: GA4_ORDER_DIMENSIONS.map((name) => ({ name })),
      metrics: [{ name: "purchaseRevenue" }],
      limit: 10000,
    });
    const rows = pickPurchaseRows(report);

    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const fetchedAt = new Date().toISOString();
    for (let i = 0; i < rows.length; i += CHUNK) {
      const batch = rows.slice(i, i + CHUNK).map((r) => ({ ...r, tenant_id: cfg.tenantId, fetched_at: fetchedAt }));
      const { error } = await supabase.from("ga4_order_sources").upsert(batch, { onConflict: "tenant_id,transaction_id" });
      if (error) throw new Error(`gravar ga4_order_sources: ${error.message}`);
    }
    log.info("ga4-order-sources ok", { days, purchases: rows.length });
    return json({ configured: true, days, purchases: rows.length });
  } catch (err) {
    if (err instanceof Response) return err;
    log.error("Erro em ga4-order-sources", err);
    return json({ error: err instanceof Error ? err.message : "Erro desconhecido" }, 500);
  }
});
