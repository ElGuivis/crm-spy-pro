import { Send, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CatalogCaptionOptions } from "@/components/catalogo/CatalogCaptionOptions";
import { captionSummary } from "@/components/catalogo/catalogCaption";
import type { CatalogProduct } from "@/components/catalogo/catalogoHelpers";
import type { CatalogCaptionPrefs } from "@/hooks/useCatalogCaptionPrefs";

interface Props {
  count: number;
  photos: number;
  /** algum produto marcado vai com 2+ fotos: só então "Juntar fotos" faz diferença */
  multiPhoto: boolean;
  sending: boolean;
  prefs: CatalogCaptionPrefs;
  update: (patch: Partial<CatalogCaptionPrefs>) => void;
  /** 1º produto marcado (prévia da legenda) */
  previewProduct?: CatalogProduct;
  onClear: () => void;
  onSend: () => void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Rodapé fixo do diálogo: o que vai junto da foto + resumo + Enviar. A linha da legenda fica sempre à vista
 * (17/12/2026: antes eram pílulas que sumiam com o teclado aberto no celular e o usuário não achava a opção);
 * "Alterar" abre as chaves com a prévia. A escolha fica salva no aparelho.
 */
export function CatalogPickerFooter({ count, photos, multiPhoto, sending, prefs, update, previewProduct, onClear, onSend }: Props) {
  const layoutNote = multiPhoto ? (prefs.joinPhotos ? " · fotos juntas" : " · fotos separadas") : "";
  return (
    <div className="shrink-0 border-t bg-card px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-4 sm:pb-3">
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="mb-2 flex min-h-9 w-full items-center gap-2 rounded-md border border-dashed px-2.5 text-left text-[13px] transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="min-w-0 flex-1 truncate">
              <span className="text-muted-foreground">Legenda: </span>
              <span className="font-medium">{captionSummary(prefs)}{layoutNote}</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-1 font-medium text-primary">
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />Alterar
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" collisionPadding={12} className="max-h-[min(70dvh,34rem)] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto">
          <CatalogCaptionOptions prefs={prefs} update={update} product={previewProduct} multiPhoto={multiPhoto} idPrefix="picker-caption" />
        </PopoverContent>
      </Popover>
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
