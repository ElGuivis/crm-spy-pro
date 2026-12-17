import { useState } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useNavigate } from "react-router-dom";
import { useTokens } from "@/contexts/TokenContext";
import { useToast } from "@/hooks/use-toast";
import { useCatalogoProducts } from "@/hooks/useCatalogoProducts";
import { SendCatalogDialog } from "./SendCatalogDialog";
import { ProductPhotosDialog } from "./ProductPhotosDialog";
import type { CatalogProduct } from "./catalogoHelpers";
import { CatalogoFilters } from "./CatalogoFilters";
import { CatalogoProductGrid } from "./CatalogoProductGrid";
import { CatalogSelectionBar } from "./CatalogSelectionBar";
import { CatalogViewToggle } from "./CatalogViewToggle";
import { useCatalogView } from "./useCatalogView";

interface Props {
  integrationId: string;
}

export function CatalogoContent({ integrationId }: Props) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { balance } = useTokens();
  const c = useCatalogoProducts(integrationId);
  const [view, setView] = useCatalogView();
  const [showSendDialog, setShowSendDialog] = useState(false);
  const [photoProduct, setPhotoProduct] = useState<CatalogProduct | null>(null);

  const tokenCost = c.selectedProducts.length;
  const photoTotal = c.selectedProducts.reduce((n, p) => n + (p.sendImages?.length ?? 1), 0);

  const handleSendClick = () => {
    if (balance < tokenCost) {
      toast({ title: "Tokens insuficientes", description: `Você precisa de ${tokenCost} tokens. Saldo: ${balance}.`, variant: "destructive" });
      return;
    }
    setShowSendDialog(true);
  };

  return (
    // pb: espaço para a barra fixa de envio não cobrir os últimos produtos
    <div className="space-y-4 p-3 pb-28 sm:p-6 sm:pb-28">
      <div className="flex items-center gap-2 sm:gap-3">
        <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0" onClick={() => navigate("/catalogo-whatsapp")} aria-label="Voltar para a escolha da loja">
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-bold leading-tight text-foreground sm:text-2xl">Catálogo WhatsApp</h1>
          <p className="truncate text-sm text-muted-foreground">
            {c.integration?.name ?? "Loja"}<span className="hidden sm:inline"> · toque nos produtos para escolher</span>
          </p>
        </div>
        <CatalogViewToggle value={view} onChange={setView} />
      </div>

      <CatalogoFilters c={c} />

      <CatalogoProductGrid
        isLoading={c.isLoading}
        error={c.error}
        products={c.filtered}
        selectedIds={c.selectedIds}
        onToggleSelect={c.toggleSelect}
        onEditPhotos={setPhotoProduct}
        photoCount={c.photoCount}
        layout={view}
        onClearFilters={c.resetFilters}
      />

      <CatalogSelectionBar count={c.selectedIds.size} photos={photoTotal} onClear={c.clearSelection} onSend={handleSendClick} />

      <ProductPhotosDialog
        product={photoProduct}
        selected={photoProduct ? (c.photoChoice[photoProduct.id] ?? []) : []}
        onClose={() => setPhotoProduct(null)}
        onSave={(urls) => photoProduct && c.setPhotos(photoProduct.id, urls)}
      />

      <SendCatalogDialog
        open={showSendDialog}
        onOpenChange={setShowSendDialog}
        products={c.selectedProducts}
        integrationId={integrationId}
        onSuccess={() => {
          c.clearSelection();
          setShowSendDialog(false);
        }}
      />
    </div>
  );
}
