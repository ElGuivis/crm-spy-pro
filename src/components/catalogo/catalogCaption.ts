import type { CatalogProduct } from "./catalogoHelpers";
import { catalogSizes } from "./sendCatalogChunks";

export interface CaptionOptions {
  /** nome em negrito (padrão: sim) */
  includeName?: boolean;
  includePrice: boolean;
  includeSizes: boolean;
  includeCode: boolean;
}

const brl = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const plain = (v: string) => v.replace(/[*_~`]/g, "").replace(/\s+/g, " ").trim();

/**
 * Prévia da legenda, linha a linha, igual à da função (supabase/functions/whatsapp-send-catalog/caption.ts):
 * "*Nome*" / "💰 R$ 1.299,90" / "📏 Tamanhos: P, M, G" / "🔖 Cód.: SKU". Lista vazia = vai só a foto.
 * Sem produto marcado, mostra um exemplo.
 */
export function previewCaption(p: CatalogProduct | undefined, o: CaptionOptions): string[] {
  const s: Pick<CatalogProduct, "name" | "price" | "sku"> & { sizes: string[] } = p
    ? { name: p.name, price: p.price, sku: p.sku, sizes: catalogSizes(p) }
    : { name: "Camiseta Exemplo - Preto", price: 129.9, sku: "CAM-001", sizes: ["P", "M", "G"] };
  const lines: string[] = [];
  if (o.includeName !== false) lines.push(`*${plain(s.name) || "Produto"}*`);
  if (o.includePrice && s.price && s.price > 0) lines.push(`💰 R$ ${brl.format(s.price)}`);
  const sizes = o.includeSizes ? s.sizes : [];
  if (sizes.length) lines.push(`📏 ${sizes.length > 1 ? "Tamanhos" : "Tamanho"}: ${sizes.join(", ")}`);
  const code = o.includeCode && s.sku ? plain(s.sku) : "";
  if (code) lines.push(`🔖 Cód.: ${code}`);
  return lines;
}

/** "Nome, preço e tamanhos": resumo curto do que vai na legenda. */
export function captionSummary(o: CaptionOptions): string {
  const on = [o.includeName !== false && "nome", o.includePrice && "preço", o.includeSizes && "tamanhos", o.includeCode && "código"]
    .filter((x): x is string => !!x);
  if (!on.length) return "Só a foto";
  const text = on.length === 1 ? on[0] : `${on.slice(0, -1).join(", ")} e ${on[on.length - 1]}`;
  return text[0].toUpperCase() + text.slice(1);
}
