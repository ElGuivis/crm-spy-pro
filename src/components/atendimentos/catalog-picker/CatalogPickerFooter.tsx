import type { ReactNode } from "react";
import { Check, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Opções do envio (as do useSendCatalog). */
export interface PickerSendOptions {
  includePrice: boolean;
  setIncludePrice: (v: boolean) => void;
  includeSizes: boolean;
  setIncludeSizes: (v: boolean) => void;
  includeCode: boolean;
  setIncludeCode: (v: boolean) => void;
  joinPhotos: boolean;
  setJoinPhotos: (v: boolean) => void;
}

interface Props {
  count: number;
  photos: number;
  /** algum produto marcado vai com 2+ fotos: só então "Juntar fotos" faz diferença */
  multiPhoto: boolean;
  sending: boolean;
  options: PickerSendOptions;
  onClear: () => void;
  onSend: () => void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function OptionPill({ on, onChange, title, children }: { on: boolean; onChange: (v: boolean) => void; title: string; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title}
      onClick={() => onChange(!on)}
      className={cn(
        "inline-flex min-h-9 items-center gap-1 rounded-full border px-2 text-[13px] font-medium sm:px-2.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        on ? "border-primary bg-green-50 text-green-800 dark:bg-green-950 dark:text-green-300" : "bg-background text-muted-foreground hover:bg-muted",
      )}
    >
      {on && <Check className="h-3.5 w-3.5" aria-hidden />}
      {children}
    </button>
  );
}

/**
 * Rodapé fixo do diálogo: o que vai na legenda + resumo + Enviar. Fica sempre à vista (antes só aparecia depois
 * de marcar e a lista pulava). Com o teclado aberto no iPhone as opções somem para sobrar espaço.
 */
export function CatalogPickerFooter({ count, photos, multiPhoto, sending, options: o, onClear, onSend }: Props) {
  return (
    <div className="shrink-0 border-t bg-card px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-4 sm:pb-3">
      <div role="group" aria-label="O que vai na legenda" className="flex flex-wrap items-center gap-1 pb-2 sm:gap-1.5 [html[data-keyboard=open]_&]:hidden">
        <span className="text-xs text-muted-foreground">Legenda:</span>
        <OptionPill on={o.includePrice} onChange={o.setIncludePrice} title="Preço na legenda">Preço</OptionPill>
        <OptionPill on={o.includeSizes} onChange={o.setIncludeSizes} title="Tamanhos com estoque na legenda">Tamanhos</OptionPill>
        <OptionPill on={o.includeCode} onChange={o.setIncludeCode} title="Código (SKU) na legenda">Código (SKU)</OptionPill>
        {multiPhoto && (
          <OptionPill on={o.joinPhotos} onChange={o.setJoinPhotos} title="Com várias fotos do mesmo produto, manda uma imagem só com todas juntas e a legenda; desligado, uma mensagem por foto">
            Juntar fotos
          </OptionPill>
        )}
      </div>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1" aria-live="polite">
          {count > 0 ? (
            <>
              <p className="text-sm font-semibold">{plural(count, "produto marcado", "produtos marcados")}</p>
              <p className="truncate text-xs text-muted-foreground">{plural(photos, "foto", "fotos")} · {plural(count, "token", "tokens")}</p>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Toque nos produtos para escolher</p>
          )}
        </div>
        {count > 0 && !sending && (
          <Button variant="ghost" className="min-h-10 shrink-0 px-3" onClick={onClear}>Limpar</Button>
        )}
        <Button onClick={onSend} disabled={sending || count === 0} className="min-h-10 shrink-0 gap-2">
          <Send className="h-4 w-4" aria-hidden />
          {sending ? "Enviando..." : "Enviar"}
        </Button>
      </div>
    </div>
  );
}
