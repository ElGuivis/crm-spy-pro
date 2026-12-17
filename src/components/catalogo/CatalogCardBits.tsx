import type { CatalogProduct } from "./catalogoHelpers";
import { productSizes } from "./catalogFilters";

const CHIP = "inline-flex items-center rounded-full border px-1.5 text-[11px] font-medium leading-[18px]";

/**
 * Tamanhos em estoque (P M G...) e aviso de produto fora do site, no rodapé do cartão.
 * Só `span`: o cartão inteiro é um botão (div dentro de botão é HTML inválido).
 */
export function CatalogCardBits({ product, compact }: { product: CatalogProduct; compact?: boolean }) {
  const sizes = productSizes(product);
  const max = compact ? 5 : 8;
  if (!sizes.length && product.onSite) return null;
  return (
    <span className="flex flex-wrap gap-1 pt-0.5">
      {!product.onSite && <span className={`${CHIP} border-amber-500 text-amber-700 dark:text-amber-400`}>Fora do site</span>}
      {sizes.slice(0, max).map(s => <span key={s} className={CHIP}>{s}</span>)}
      {sizes.length > max && <span className={CHIP}>+{sizes.length - max}</span>}
    </span>
  );
}
