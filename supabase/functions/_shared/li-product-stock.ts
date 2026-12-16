// Estoque de um produto da Loja Integrada, com a mesma regra da sincronização principal (li-sync-products.ts):
// /produto_estoque/{id} (quantidade_disponivel, senão quantidade); se a chamada falhar, vale o estoque_quantidade do
// próprio produto. O produto NÃO tem o campo `estoque`: o webhook e a conciliação liam esse campo e gravavam 0
// (16/12/2026: 51 produtos à venda apareciam esgotados no CRM; os 50 mais novos, sempre).
const LI_API_BASE = "https://api.awsli.com.br/v1";

export type LiStock = { stock: number; managed: boolean };

/** Estoque que o próprio produto (GET /produto/{id}) traz. */
export function stockFromProduct(product: Record<string, unknown>): LiStock {
  return { stock: Math.max(Number(product.estoque_quantidade) || 0, 0), managed: product.estoque_gerenciado === true };
}

/** Estoque disponível pela API de estoque (1 chamada); na falha, o do produto. */
export async function fetchLiStock(authHeader: string, productId: string | number, product: Record<string, unknown>): Promise<LiStock> {
  const fallback = stockFromProduct(product);
  try {
    const res = await fetch(`${LI_API_BASE}/produto_estoque/${productId}`, { headers: { Authorization: authHeader }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return fallback;
    const s = await res.json() as { gerenciado?: unknown; quantidade_disponivel?: unknown; quantidade?: unknown };
    return { managed: s.gerenciado === true, stock: Math.max(Number(s.quantidade_disponivel ?? s.quantidade) || 0, 0) };
  } catch {
    return fallback;
  }
}
