import { memo } from "react";
import { Check, ImageOff, Images } from "lucide-react";
import { cn } from "@/lib/utils";
import { type CatalogProduct, formatCatalogCurrency, MAX_CATALOG_PHOTOS, thumbUrl } from "./catalogoHelpers";
import { productSizes } from "./catalogFilters";
import { CatalogCardBits } from "./CatalogCardBits";

/** `list` = linha com foto pequena e o nome inteiro (padrão no celular); `grid` = cartões com foto quadrada. */
export type CatalogLayout = "list" | "grid";

interface Props {
  product: CatalogProduct;
  layout: CatalogLayout;
  selected: boolean;
  /** quantas fotos vão no envio (botão "Fotos n/3") */
  photos: number;
  onToggle: (id: string) => void;
  /** abre a escolha de fotos (só aparece no produto marcado com mais de uma foto) */
  onEditPhotos?: (p: CatalogProduct) => void;
}

/**
 * Foto sempre em miniatura (`thumbUrl`: 380 px da Loja Integrada, imgproxy do Storage) e em `absolute inset-0`.
 * Com `h-full` o Safari não limitava a altura dentro da rolagem do diálogo: a foto original do Bling
 * (até 2000 px de altura) ficava 170x2000 e o cartão mostrava só um pedaço ampliado dela.
 */
function Thumb({ url, className }: { url: string | null; className: string }) {
  return (
    <span className={cn("relative block shrink-0 overflow-hidden bg-muted", className)}>
      {url
        ? <img src={thumbUrl(url)} alt="" loading="lazy" decoding="async" draggable={false} className="absolute inset-0 h-full w-full object-cover" />
        : <ImageOff className="absolute inset-0 m-auto h-6 w-6 text-muted-foreground" aria-hidden />}
    </span>
  );
}

function describe(p: CatalogProduct, price: string) {
  const sizes = productSizes(p);
  return [p.name, price, `${p.stock} em estoque`, sizes.length ? `tamanhos ${sizes.join(", ")}` : "", p.onSite ? "" : "fora do site"]
    .filter(Boolean).join(". ");
}

/** Cartão do produto no Catálogo WhatsApp (página e conversa). Tocar em qualquer parte marca ou desmarca. */
export const CatalogProductCard = memo(function CatalogProductCard({ product: p, layout, selected, photos, onToggle, onEditPhotos }: Props) {
  const list = layout === "list";
  const price = formatCatalogCurrency(p.price);
  const showPhotos = selected && p.images.length > 1 && !!onEditPhotos;

  return (
    <div className={cn(
      "overflow-hidden rounded-lg border bg-card text-card-foreground transition-colors",
      selected ? "border-primary bg-primary/5 ring-1 ring-primary" : "[@media(hover:hover)]:hover:border-primary/40",
    )}>
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        aria-label={describe(p, price)}
        title={p.name}
        onClick={() => onToggle(p.id)}
        className={cn(
          "w-full touch-manipulation text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          list ? "flex gap-3 p-2" : "block",
        )}
      >
        <span className={cn("relative block", list && "shrink-0")}>
          <Thumb url={p.imageUrl} className={list ? "h-20 w-20 rounded-md" : "aspect-square w-full"} />
          <span aria-hidden className={cn(
            "absolute left-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full border-2 shadow-sm",
            selected ? "border-primary bg-primary text-primary-foreground" : "border-white bg-black/30",
          )}>
            {selected && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
          </span>
          {!list && (
            <span className="absolute right-1.5 top-1.5 rounded-full bg-green-700 px-1.5 text-xs font-semibold leading-5 text-white">{p.stock} un</span>
          )}
        </span>
        <span className={cn("flex min-w-0 flex-1 flex-col gap-0.5", list ? "py-0.5" : "p-2.5")}>
          <span className="line-clamp-3 break-words text-sm font-medium leading-snug">{p.name}</span>
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-base font-bold tabular-nums text-green-700 dark:text-green-400">{price}</span>
            {list && <span className="text-xs text-muted-foreground">{p.stock} un</span>}
          </span>
          <CatalogCardBits product={p} compact={!list} />
        </span>
      </button>
      {showPhotos && (
        <div className={list ? "pb-2 pl-[6.25rem] pr-2" : "px-2.5 pb-2.5"}>
          <button
            type="button"
            onClick={() => onEditPhotos?.(p)}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-md border bg-background px-3 text-sm font-medium text-primary hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Images className="h-4 w-4" aria-hidden />
            Fotos {photos}/{MAX_CATALOG_PHOTOS}
          </button>
        </div>
      )}
    </div>
  );
});
