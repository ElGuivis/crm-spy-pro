import { useState } from "react";
import { ShoppingBag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { CatalogPickerDialog } from "../CatalogPickerDialog";
import { useCatalogStores } from "./useCatalogStores";

interface Props {
  conversationId?: string | null;
  /** loja da caixa de entrada da conversa (padrão do catálogo) */
  integrationId?: string | null;
  contactPhone?: string;
  /** número da conversa desconectado: o catálogo não sai (botão desligado, com o motivo) */
  channelStatus?: "connected" | "disconnected" | null;
  onSendNote: (note: string) => void;
}

/**
 * Botão do catálogo na barra da conversa + o diálogo. Aparece com qualquer loja de produtos do tenant:
 * antes só com a caixa de entrada ligada a uma loja, e só mostrava essa loja.
 */
export function ComposerCatalogButton({ conversationId, integrationId, contactPhone, channelStatus, onSendNote }: Props) {
  const [open, setOpen] = useState(false);
  const { data: stores } = useCatalogStores(!!conversationId);
  if (!conversationId || (!integrationId && !stores?.length)) return null;
  const offline = channelStatus === "disconnected";

  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          {/* span: botão desligado não recebe o toque/hover que mostra a dica */}
          <span tabIndex={offline ? 0 : -1} className="inline-flex">
            <Button variant="ghost" size="icon" className="h-9 w-9 md:h-7 md:w-7" onClick={() => setOpen(true)} disabled={offline}
              aria-label={offline ? "Catálogo indisponível: WhatsApp desconectado" : "Catálogo de produtos"}>
              <ShoppingBag className="h-3.5 w-3.5" />
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" className="max-w-60 text-xs">
          {offline ? "O WhatsApp desta conversa está desconectado. Reconecte o número em Canais para mandar o catálogo." : "Catálogo de produtos"}
        </TooltipContent>
      </Tooltip>
      <CatalogPickerDialog
        open={open}
        onOpenChange={setOpen}
        defaultIntegrationId={integrationId ?? null}
        contactPhone={contactPhone || ""}
        conversationId={conversationId}
        onSendNote={onSendNote}
      />
    </>
  );
}
