import type { CatalogoState } from "@/hooks/useCatalogoProducts";
import { CatalogFilterControls } from "@/components/catalogo/CatalogFilterControls";

/**
 * Filtros do envio de catálogo pelo atendimento (os mesmos da página). As opções do envio (preço na
 * legenda, juntar fotos) foram para o rodapé, junto do botão Enviar: aqui ocupavam espaço da lista no celular.
 */
export function CatalogPickerFilters({ c }: { c: CatalogoState }) {
  return (
    <div className="shrink-0 px-3 pb-2 sm:px-4">
      <CatalogFilterControls c={c} compact idPrefix="picker" />
    </div>
  );
}
