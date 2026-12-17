import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { MAX_CATALOG_PHOTOS, thumbUrl, type CatalogProduct } from "./catalogoHelpers";

interface Props {
  product: CatalogProduct | null;
  /** fotos escolhidas hoje (na ordem de envio) */
  selected: string[];
  onClose: () => void;
  onSave: (urls: string[]) => void;
}

/** Escolhe até 3 fotos do mesmo produto para enviar no WhatsApp. A ordem do toque é a ordem do envio; a 1ª leva a legenda (nome e preço). */
export function ProductPhotosDialog({ product, selected, onClose, onSave }: Props) {
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => { if (product) setPicked(selected.length ? selected : product.imageUrl ? [product.imageUrl] : []); }, [product?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (url: string) =>
    setPicked((cur) => (cur.includes(url) ? cur.filter((u) => u !== url) : cur.length >= MAX_CATALOG_PHOTOS ? cur : [...cur, url]));
  const full = picked.length >= MAX_CATALOG_PHOTOS;

  return (
    <Dialog open={!!product} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[90dvh] max-w-2xl flex-col gap-3 p-4 sm:p-6">
        <DialogHeader className="pr-6 text-left">
          <DialogTitle className="line-clamp-2 leading-snug">{product?.name}</DialogTitle>
          <DialogDescription>
            Escolha até {MAX_CATALOG_PHOTOS} fotos. A ordem do toque é a ordem do envio; a 1ª leva o nome e o preço.
          </DialogDescription>
        </DialogHeader>

        {/* 2 colunas no celular: dá para ver a foto e comparar */}
        <div className="-mx-1 grid min-h-0 grid-cols-2 gap-2 overflow-y-auto overscroll-contain px-1 py-1 sm:grid-cols-3">
          {(product?.images ?? []).map((url, i) => {
            const order = picked.indexOf(url) + 1;
            const disabled = !order && full;
            return (
              <button
                key={url}
                type="button"
                disabled={disabled}
                onClick={() => toggle(url)}
                aria-pressed={order > 0}
                aria-label={order ? `Foto ${i + 1}: vai em ${order}º lugar` : `Foto ${i + 1}: escolher`}
                className={cn(
                  "relative aspect-square overflow-hidden rounded-lg border bg-muted transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  order ? "ring-2 ring-primary" : "",
                  disabled ? "opacity-40" : "hover:shadow-md",
                )}
              >
                {/* absolute: com h-full o Safari deixava a foto passar da caixa */}
                <img src={thumbUrl(url)} alt="" className="absolute inset-0 h-full w-full object-cover" loading="lazy" decoding="async" />
                {order > 0 && (
                  <span className="absolute left-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground shadow">{order}</span>
                )}
                {order === 1 && <span className="absolute bottom-1.5 left-1.5 rounded bg-background/90 px-1.5 py-0.5 text-[11px] font-medium">com legenda</span>}
                {order > 0 && <Check className="absolute right-1.5 top-1.5 h-5 w-5 rounded-full bg-background/90 p-0.5 text-primary" aria-hidden />}
              </button>
            );
          })}
        </div>

        <DialogFooter className="items-center gap-2 sm:justify-between">
          <span className="text-sm text-muted-foreground">{picked.length}/{MAX_CATALOG_PHOTOS} fotos · 1 token por produto</span>
          <div className="flex w-full gap-2 sm:w-auto">
            <Button variant="outline" className="min-h-10 flex-1 sm:flex-none" onClick={onClose}>Cancelar</Button>
            <Button className="min-h-10 flex-1 sm:flex-none" disabled={!picked.length} onClick={() => { onSave(picked); onClose(); }}>Usar estas fotos</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
