/**
 * Busca UM produto da Loja Integrada pela API e grava em li_products (usado pela rodada de produtos novos).
 * Também acha produtos PAI que faltam (16/12/2026): a rodada só lê a 1ª página de /produto (50 mais novos) e, quando
 * a loja lança mais de 50 itens de uma vez, as variações (ids maiores) enchem essa página e o pai fica na 2ª para
 * sempre. Sem o pai a variação não tem nome de produto nem foto e some do Catálogo WhatsApp (Use Chronic: 10
 * camisetas Streetwear de 14/12, 50 variações em estoque; Outback: 1).
 */
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { createLogger } from "./correlation.ts";
const log = createLogger("li-sync-products", "shared");

const LI_API_BASE = "https://api.awsli.com.br/v1";

/** estoque_quantidade do JSON do produto ("2.000" ou 2) → número ≥ 0 */
export const jsonStock = (v: unknown): number => Math.max(Number(v) || 0, 0);

/** Pais faltando buscados por rodada (cada um custa 3 chamadas à API; o limite da loja é 100/min). */
export const MISSING_PARENTS_PER_ROUND = 10;
/** Variações mais novas conferidas por rodada (lançamentos recentes têm os maiores ids). */
const RECENT_VARIATIONS = 300;

/** "/api/v1/produto/405900680" → 405900680 */
export function liParentId(pai: unknown): number | null {
  if (typeof pai !== "string") return null;
  const m = pai.match(/\/produto\/(\d+)/);
  return m ? Number(m[1]) : null;
}

async function liJson(authHeader: string, path: string): Promise<Record<string, unknown> | null> {
  const res = await fetch(`${LI_API_BASE}${path}`, { headers: { Authorization: authHeader } });
  if (!res.ok) { await res.body?.cancel(); return null; }
  return await res.json() as Record<string, unknown>;
}

/** Busca o produto (detalhe, foto principal e estoque disponível) e grava. Devolve o nome ou lança erro. */
export async function fetchAndSaveLiProduct(
  supabase: SupabaseClient, authHeader: string, tenantId: string | null, integrationId: string, liId: number,
): Promise<string> {
  const productRes = await fetch(`${LI_API_BASE}/produto/${liId}`, { headers: { Authorization: authHeader } });
  if (!productRes.ok) { await productRes.body?.cancel(); throw new Error(`API ${productRes.status}`); }
  const product = await productRes.json() as Record<string, unknown>;

  let imagemUrl: string | null = null;
  const imgMatch = typeof product.imagem_principal === "string" ? product.imagem_principal.match(/\/produto_imagem\/(\d+)/) : null;
  if (imgMatch) {
    const img = await liJson(authHeader, `/produto_imagem/${imgMatch[1]}`).catch(() => null);
    const url = img?.grande || img?.media || img?.pequena;
    imagemUrl = typeof url === "string" ? url : null;
  }

  // Estoque: /produto_estoque/{id}; se falhar, o estoque_quantidade do próprio produto
  let estoqueQuantidade = jsonStock(product.estoque_quantidade);
  let estoqueGerenciado = product.estoque_gerenciado === true;
  const stock = await liJson(authHeader, `/produto_estoque/${liId}`).catch(() => null);
  if (stock) {
    estoqueGerenciado = stock.gerenciado === true;
    estoqueQuantidade = jsonStock(stock.quantidade_disponivel ?? stock.quantidade ?? 0);
  }
  await new Promise((r) => setTimeout(r, 25));

  const num = (v: unknown) => (v ? parseFloat(String(v)) : null);
  const { error } = await supabase.from("li_products").upsert({
    loja_integrada_product_id: product.id,
    tenant_id: tenantId,
    integration_id: integrationId,
    name: (product.nome as string) || "Sem nome",
    sku: (product.sku as string) || null,
    price: num(product.preco_cheio),
    promotional_price: num(product.preco_promocional),
    cost_price: num(product.preco_custo),
    stock: estoqueQuantidade,
    stock_managed: estoqueGerenciado,
    active: product.ativo !== false,
    image_url: imagemUrl,
    raw_json: product,
    updated_at_remote: product.data_modificacao || null,
    updated_at_local: new Date().toISOString(),
  }, { onConflict: "integration_id,loja_integrada_product_id" });
  if (error) throw new Error(`DB error: ${error.message}`);
  return String(product.nome ?? liId);
}

/**
 * Ids de produtos PAI citados por variações (as da página recém-lida e as mais novas do banco) que não estão
 * em li_products. No máximo `limit`; com mais que isso, sorteia: um pai apagado na loja (404) continua "faltando"
 * e, na ordem fixa, ocupava a mesma vaga em toda rodada e travava os outros para sempre.
 */
export async function findMissingLiParents(
  supabase: SupabaseClient, integrationId: string, listed: Record<string, unknown>[], limit = MISSING_PARENTS_PER_ROUND,
): Promise<number[]> {
  const ids = new Set<number>();
  for (const p of listed) { const id = liParentId(p.pai); if (id) ids.add(id); }

  const { data: recent, error } = await supabase.from("li_products")
    .select("pai:raw_json->>pai")
    .eq("integration_id", integrationId)
    .eq("raw_json->>tipo", "atributo_opcao")
    .or("raw_json->>removido.is.null,raw_json->>removido.eq.false") // variação na lixeira: o pai some junto (404)
    .order("loja_integrada_product_id", { ascending: false })
    .limit(RECENT_VARIATIONS);
  if (error) log.error("[PRODUCTS] Falha ao ler variações recentes:", error.message);
  for (const r of (recent ?? []) as { pai: string | null }[]) { const id = liParentId(r.pai); if (id) ids.add(id); }
  if (!ids.size) return [];

  const { data: present, error: presentError } = await supabase.from("li_products")
    .select("loja_integrada_product_id")
    .eq("integration_id", integrationId)
    .in("loja_integrada_product_id", [...ids]);
  if (presentError) throw new Error(`DB error: ${presentError.message}`);
  const have = new Set((present ?? []).map((r: { loja_integrada_product_id: number }) => Number(r.loja_integrada_product_id)));
  return pickSome([...ids].filter((id) => !have.has(id)).sort((a, b) => b - a), limit);
}

/** Até `limit` itens: todos (na ordem) se couberem; senão uma amostra sorteada. */
export function pickSome<T>(list: T[], limit: number, random: () => number = Math.random): T[] {
  if (list.length <= limit) return list;
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, limit);
}
