/**
 * Legenda do produto no WhatsApp (16/12/2026): nome em negrito, preço, tamanhos em estoque e código.
 * Os tamanhos vêm do navegador já filtrados (só variações com estoque, `sizes` em toCatalogPayload) e o código é o SKU.
 * 17/12/2026: o nome também pode sair (a pessoa escolhe o que vai); tudo desligado = foto sem legenda (texto vazio).
 */

export interface CaptionProduct {
  name?: unknown;
  price?: unknown;
  sizes?: unknown;
  sku?: unknown;
}

export interface CaptionOptions {
  /** nome em negrito (padrão: sim) */
  includeName?: boolean;
  includePrice: boolean;
  includeSizes: boolean;
  includeCode: boolean;
}

const MAX_NAME = 200;
const MAX_SIZES = 20;
const MAX_SIZE_LEN = 12;
const MAX_CODE = 40;

const brl = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "R$ 1.299,90" */
export function formatBRL(value: number): string {
  return `R$ ${brl.format(value)}`;
}

/** Texto curto, sem os marcadores de formatação do WhatsApp (* _ ~ `), que quebrariam o negrito do nome. */
function plain(v: unknown, max: number): string {
  if (typeof v !== "string" && typeof v !== "number") return "";
  return String(v).replace(/[*_~`]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Nome do produto como vai na legenda (sem marcadores e espaços repetidos). */
export function cleanProductName(name: unknown): string {
  return plain(name, MAX_NAME) || "Produto";
}

/** Tamanhos válidos, sem repetir, na ordem recebida (o navegador já manda em ordem de grade). */
export function cleanSizes(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const s of raw) {
    const v = plain(s, MAX_SIZE_LEN);
    if (v && !out.includes(v)) out.push(v);
    if (out.length >= MAX_SIZES) break;
  }
  return out;
}

export function buildCaption(p: CaptionProduct, o: CaptionOptions): string {
  const lines: string[] = [];
  if (o.includeName !== false) lines.push(`*${cleanProductName(p.name)}*`);
  const price = typeof p.price === "number" ? p.price : Number(p.price);
  if (o.includePrice && Number.isFinite(price) && price > 0) lines.push(`💰 ${formatBRL(price)}`);
  const sizes = o.includeSizes ? cleanSizes(p.sizes) : [];
  if (sizes.length) lines.push(`📏 ${sizes.length > 1 ? "Tamanhos" : "Tamanho"}: ${sizes.join(", ")}`);
  const code = o.includeCode ? plain(p.sku, MAX_CODE) : "";
  if (code) lines.push(`🔖 Cód.: ${code}`);
  return lines.join("\n");
}
