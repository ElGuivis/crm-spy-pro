import { useState } from "react";
import { useCatalogoProducts } from "@/hooks/useCatalogoProducts";
import { useSendCatalog } from "@/hooks/useSendCatalog";
import type { CatalogProduct } from "@/components/catalogo/catalogoHelpers";
import type { CatalogLayout } from "@/components/catalogo/CatalogProductCard";
import { ProductPhotosDialog } from "@/components/catalogo/ProductPhotosDialog";
import { CatalogPickerFilters } from "./CatalogPickerFilters";
import { CatalogPickerGrid } from "./CatalogPickerGrid";
import { CatalogPickerFooter } from "./CatalogPickerFooter";

interface Props {
  integrationId: string;
  contactPhone: string;
  conversationId: string;
  layout: CatalogLayout;
  onSendNote: (content: string) => void;
  onSent: () => void;
}

/** Produtos de UMA loja no diálogo da conversa. O pai monta com `key` = loja: trocar de loja zera filtros e seleção. */
export function CatalogPickerBody({ integrationId, contactPhone, conversationId, layout, onSendNote, onSent }: Props) {
  const c = useCatalogoProducts(integrationId);
  const [photoProduct, setPhotoProduct] = useState<CatalogProduct | null>(null);
  // conversationId: o envio sai pelo número de WhatsApp da própria conversa e fica no histórico dela
  const sender = useSendCatalog({ integrationId, contactPhone, conversationId, onSendNote, onSent: () => { c.clearSelection(); onSent(); } });
  const photos = c.selectedProducts.reduce((n, p) => n + (p.sendImages?.length ?? 1), 0);
  const multiPhoto = c.selectedProducts.some(p => (p.sendImages?.length ?? 1) > 1);

  return (
    <>
      <CatalogPickerFilters c={c} />
      <CatalogPickerGrid
        isLoading={c.isLoading}
        error={c.error}
        products={c.filtered}
        selectedIds={c.selectedIds}
        onToggleSelect={c.toggleSelect}
        onEditPhotos={setPhotoProduct}
        photoCount={c.photoCount}
        layout={layout}
        onClearFilters={c.resetFilters}
      />
      <CatalogPickerFooter
        count={c.selectedIds.size}
        photos={photos}
        multiPhoto={multiPhoto}
        sending={sender.sending}
        prefs={sender.prefs}
        update={sender.update}
        previewProduct={c.selectedProducts[0]}
        onClear={c.clearSelection}
        onSend={() => sender.send(c.selectedProducts)}
      />
      <ProductPhotosDialog
        product={photoProduct}
        selected={photoProduct ? (c.photoChoice[photoProduct.id] ?? []) : []}
        onClose={() => setPhotoProduct(null)}
        onSave={(urls) => photoProduct && c.setPhotos(photoProduct.id, urls)}
      />
    </>
  );
}
