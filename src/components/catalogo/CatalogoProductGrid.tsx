import { useEffect, useRef, useState } from "react";
import { Package, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { CatalogProduct } from "./catalogoHelpers";
import { CatalogProductCard, type CatalogLayout } from "./CatalogProductCard";

/** Cartões montados por vez: a Use Chronic passa de 500 produtos e o celular travava montando todos com foto. */
const PAGE = 48;

interface Props {
  isLoading: boolean;
  error?: unknown;
  products: CatalogProduct[];
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onEditPhotos?: (p: CatalogProduct) => void;
  photoCount: (p: CatalogProduct) => number;
  layout: CatalogLayout;
  /** grade mais estreita (diálogo da conversa) */
  dense?: boolean;
  /** com filtro ligado, o estado vazio oferece limpar */
  onClearFilters?: () => void;
}

const GRID = {
  list: "grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3",
  grid: "grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5",
  gridDense: "grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4",
  listDense: "grid grid-cols-1 gap-2 md:grid-cols-2",
};

/** Lista de produtos do Catálogo WhatsApp (página e conversa): carregando, erro, vazio e cartões em lotes. */
export function CatalogoProductGrid({ isLoading, error, products, selectedIds, onToggleSelect, onEditPhotos, photoCount, layout, dense, onClearFilters }: Props) {
  const [limit, setLimit] = useState(PAGE);
  const [shownFor, setShownFor] = useState(products);
  // filtro mudou: volta ao 1º lote (estado derivado na renderização, sem efeito)
  if (shownFor !== products) { setShownFor(products); setLimit(PAGE); }

  const sentinel = useRef<HTMLButtonElement>(null);
  const hasMore = products.length > limit;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore || typeof IntersectionObserver === "undefined") return;
    // dentro do diálogo a rolagem é da caixa, não da página
    const root = el.closest<HTMLElement>("[data-catalog-scroll]");
    const io = new IntersectionObserver(
      (entries) => { if (entries.some(e => e.isIntersecting)) setLimit(l => l + PAGE); },
      { root, rootMargin: "600px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, limit]);

  const cls = dense ? (layout === "list" ? GRID.listDense : GRID.gridDense) : GRID[layout];

  if (isLoading) {
    return (
      <div className={cls} aria-busy="true" aria-label="Carregando produtos">
        {Array.from({ length: layout === "list" ? 8 : 10 }).map((_, i) => (
          <Skeleton key={i} className={cn("rounded-lg", layout === "list" ? "h-24" : "aspect-[3/4]")} />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
        <AlertTriangle className="h-8 w-8 text-destructive" aria-hidden />
        <p className="font-medium text-foreground">Não foi possível carregar os produtos desta loja.</p>
        <p>Confira a conexão e abra o catálogo de novo.</p>
      </div>
    );
  }

  if (products.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
        <Package className="h-10 w-10" aria-hidden />
        <p className="text-base font-medium text-foreground">Nenhum produto encontrado</p>
        <p>Mude a busca ou os filtros. Produto novo aparece depois da sincronização da loja.</p>
        {onClearFilters && <Button variant="outline" size="sm" className="mt-1 min-h-10" onClick={onClearFilters}>Limpar filtros</Button>}
      </div>
    );
  }

  return (
    <>
      <div className={cls}>
        {products.slice(0, limit).map(p => (
          <CatalogProductCard
            key={p.id}
            product={p}
            layout={layout}
            selected={selectedIds.has(p.id)}
            photos={photoCount(p)}
            onToggle={onToggleSelect}
            onEditPhotos={onEditPhotos}
          />
        ))}
      </div>
      {hasMore && (
        <div className="flex justify-center pt-3">
          <Button ref={sentinel} variant="outline" className="min-h-10" onClick={() => setLimit(l => l + PAGE)}>
            Mostrar mais ({products.length - limit})
          </Button>
        </div>
      )}
    </>
  );
}
