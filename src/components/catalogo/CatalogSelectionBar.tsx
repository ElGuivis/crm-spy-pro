import { Send, X } from "lucide-react";
import { Button } from "@/components/ui/button";

interface Props {
  count: number;
  photos: number;
  onClear: () => void;
  onSend: () => void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Barra fixa embaixo com o que foi marcado e o botão de enviar. Antes o botão ficava só no topo da página:
 * no celular, depois de rolar a lista, era preciso voltar lá em cima para enviar.
 */
export function CatalogSelectionBar({ count, photos, onClear, onSend }: Props) {
  if (count === 0) return null;
  return (
    <div
      role="region"
      aria-label="Produtos marcados"
      className="fixed inset-x-0 bottom-0 z-40 border-t bg-card/95 px-3 pt-2 shadow-[0_-4px_12px_rgba(0,0,0,0.06)] backdrop-blur md:left-64 md:px-6 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      <div className="mx-auto flex max-w-5xl items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold" aria-live="polite">{plural(count, "produto marcado", "produtos marcados")}</p>
          <p className="truncate text-xs text-muted-foreground">{plural(photos, "foto", "fotos")} · {plural(count, "token", "tokens")}</p>
        </div>
        <Button variant="ghost" className="min-h-10 shrink-0 px-3" onClick={onClear}>
          <X className="mr-1 h-4 w-4" aria-hidden />Limpar
        </Button>
        <Button className="min-h-10 shrink-0 gap-2" onClick={onSend}>
          <Send className="h-4 w-4" aria-hidden />Enviar
        </Button>
      </div>
    </div>
  );
}
