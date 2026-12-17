import type { CatalogProduct } from "./catalogoHelpers";
import { catalogSizes } from "./sendCatalogChunks";

export interface CaptionOptions {
  includePrice: boolean;
  includeSizes: boolean;
  includeCode: boolean;
}

const brl = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plain = (v: string) => v.replace(/[*_~`]/g, "").replace(/\s+/g, " ").trim();

/**
 * Prévia da legenda, linha a linha, igual à da função (supabase/functions/whatsapp-send-catalog/caption.ts):
 * "*Nome*" / "💰 R$ 1.299,90" / "📏 Tamanhos: P, M, G" / "🔖 Cód.: SKU".
 */
export function previewCaption(p: CatalogProduct | undefined, o: CaptionOptions): string[] {
  if (!p) return ["*Produto*"];
  const lines = [`*${plain(p.name) || "Produto"}*`];
  if (o.includePrice && p.price && p.price > 0) lines.push(`💰 R$ ${brl.format(p.price)}`);
  const sizes = o.includeSizes ? catalogSizes(p) : [];
  if (sizes.length) lines.push(`📏 ${sizes.length > 1 ? "Tamanhos" : "Tamanho"}: ${sizes.join(", ")}`);
  const code = o.includeCode && p.sku ? plain(p.sku) : "";
  if (code) lines.push(`🔖 Cód.: ${code}`);
  return lines;
}
