import { Package, Store } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { useAuth } from "@/contexts/AuthContext";
import { CatalogViewToggle } from "@/components/catalogo/CatalogViewToggle";
import { useCatalogView } from "@/components/catalogo/useCatalogView";
import { CatalogPickerBody } from "./catalog-picker/CatalogPickerBody";
import { CatalogStoreSwitcher } from "./catalog-picker/CatalogStoreSwitcher";
import { storeLabel, useCatalogStoreChoice, useCatalogStores } from "./catalog-picker/useCatalogStores";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** loja da caixa de entrada da conversa (`inboxes.integration_id`): a padrão quando não há escolha guardada */
  defaultIntegrationId: string | null;
  contactPhone: string;
  conversationId: string;
  onSendNote: (content: string) => void;
}

/**
 * Celular: tela cheia na área VISÍVEL (`--vv-*` do useVisualViewport, ligado em Atendimentos), então o rodapé
 * com Enviar fica acima do teclado do iPhone. Antes: 85vh (maior que a tela com a barra do Safari à mostra).
 */
const CONTENT = [
  "flex flex-col gap-0 overflow-hidden p-0 sm:h-[85dvh] sm:max-w-4xl",
  "max-sm:left-0 max-sm:top-[var(--vv-top,0px)] max-sm:h-[var(--vv-height,100dvh)] max-sm:max-w-none",
  "max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0",
  "max-sm:data-[state=open]:slide-in-from-left-0 max-sm:data-[state=open]:slide-in-from-top-0",
  "max-sm:data-[state=closed]:slide-out-to-left-0 max-sm:data-[state=closed]:slide-out-to-top-0",
].join(" ");

export function CatalogPickerDialog({ open, onOpenChange, defaultIntegrationId, contactPhone, conversationId, onSendNote }: Props) {
  const { tenantId } = useAuth();
  const { data: stores = [], isLoading: storesLoading } = useCatalogStores();
  const { storeId, choose } = useCatalogStoreChoice(tenantId, defaultIntegrationId, stores, storesLoading);
  const [view, setView] = useCatalogView();
  const current = stores.find(s => s.id === storeId);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={CONTENT}>
        <DialogHeader className="shrink-0 flex-row items-center gap-2 space-y-0 px-3 pb-2 pr-14 pt-3 text-left sm:px-4 sm:pr-14 sm:pt-4">
          <div className="min-w-0 flex-1">
            <DialogTitle className="flex items-center gap-2">
              <Package className="h-5 w-5 shrink-0 text-primary" aria-hidden />
              Catálogo de produtos
            </DialogTitle>
            <DialogDescription className="truncate">
              {stores.length > 1 ? "Escolha a loja e os produtos" : `${current ? storeLabel(current) : "Loja"} · toque nos produtos para escolher`}
            </DialogDescription>
          </div>
          <CatalogViewToggle value={view} onChange={setView} />
        </DialogHeader>

        <CatalogStoreSwitcher stores={stores} value={storeId} onChange={choose} />

        {storeId ? (
          <CatalogPickerBody
            key={storeId}
            integrationId={storeId}
            contactPhone={contactPhone}
            conversationId={conversationId}
            layout={view}
            onSendNote={onSendNote}
            onSent={() => onOpenChange(false)}
          />
        ) : !storesLoading && (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground">
            <Store className="h-10 w-10" aria-hidden />
            <p className="font-medium text-foreground">Nenhuma loja de produtos conectada</p>
            <p>Conecte a Loja Integrada ou o Bling em Integrações para mandar produtos pela conversa.</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
