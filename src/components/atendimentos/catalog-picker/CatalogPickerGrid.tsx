import type { CatalogProduct } from "@/components/catalogo/catalogoHelpers";
import type { CatalogLayout } from "@/components/catalogo/CatalogProductCard";
import { CatalogoProductGrid } from "@/components/catalogo/CatalogoProductGrid";

interface Props {
  isLoading: boolean;
  error?: unknown;
  products: CatalogProduct[];
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  onEditPhotos?: (p: CatalogProduct) => void;
  photoCount: (p: CatalogProduct) => number;
  layout: CatalogLayout;
  onClearFilters?: () => void;
}

/**
 * Área que rola no diálogo da conversa. Rolagem nativa (não o ScrollArea do Radix): o ScrollArea embrulha o
 * conteúdo num `display: table` e, no Safari, a foto com `h-full` saía com a altura original (2000 px).
 */
export function CatalogPickerGrid(props: Props) {
  return (
    <div data-catalog-scroll className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-3 pt-1 sm:px-4">
      <CatalogoProductGrid {...props} dense />
    </div>
  );
}
