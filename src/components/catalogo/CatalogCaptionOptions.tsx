import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { CatalogCaptionPrefs } from "@/hooks/useCatalogCaptionPrefs";
import type { CatalogProduct } from "./catalogoHelpers";
import { previewCaption } from "./catalogCaption";

interface Props {
  prefs: CatalogCaptionPrefs;
  update: (patch: Partial<CatalogCaptionPrefs>) => void;
  /** produto da prévia (o 1º marcado) */
  product?: CatalogProduct;
  /** algum produto vai com 2+ fotos: só então "Juntar as fotos" faz diferença */
  multiPhoto: boolean;
  /** prefixo dos ids (a página e a conversa podem estar montadas juntas) */
  idPrefix: string;
}

const ROWS: { key: keyof CatalogCaptionPrefs; label: string; hint?: string }[] = [
  { key: "includeName", label: "Nome do produto" },
  { key: "includePrice", label: "Preço" },
  { key: "includeSizes", label: "Tamanhos disponíveis", hint: "Só os tamanhos com estoque" },
  { key: "includeCode", label: "Código (SKU)" },
];

/** O que vai junto da foto + prévia da legenda. A escolha fica salva no aparelho (useCatalogCaptionPrefs). */
export function CatalogCaptionOptions({ prefs, update, product, multiPhoto, idPrefix }: Props) {
  const lines = previewCaption(product, prefs);
  return (
    <div className="space-y-3">
      <fieldset className="divide-y">
        <legend className="pb-1 text-sm font-medium">O que vai junto da foto</legend>
        {ROWS.map(({ key, label, hint }) => (
          <div key={key} className="flex min-h-10 items-center justify-between gap-3 py-1">
            <Label htmlFor={`${idPrefix}-${key}`} className="font-normal leading-tight">
              {label}
              {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
            </Label>
            <Switch id={`${idPrefix}-${key}`} checked={prefs[key]} onCheckedChange={(v) => update({ [key]: v })} />
          </div>
        ))}
        {multiPhoto && (
          <div className="flex min-h-10 items-center justify-between gap-3 py-1">
            <Label htmlFor={`${idPrefix}-joinPhotos`} className="font-normal leading-tight">
              Juntar as fotos de cada produto
              <span className="block text-xs text-muted-foreground">Uma imagem só com a legenda. Desligado, cada foto vai numa mensagem.</span>
            </Label>
            <Switch id={`${idPrefix}-joinPhotos`} checked={prefs.joinPhotos} onCheckedChange={(v) => update({ joinPhotos: v })} />
          </div>
        )}
      </fieldset>
      <div className="space-y-1 rounded-lg border bg-muted/50 p-3" aria-live="polite">
        <p className="text-xs font-medium text-muted-foreground">Prévia da legenda{product ? "" : " (exemplo)"}</p>
        {lines.length ? (
          <p className="whitespace-pre-line break-words text-sm">{lines.join("\n")}</p>
        ) : (
          <p className="text-sm text-muted-foreground">Vai só a foto, sem legenda.</p>
        )}
      </div>
    </div>
  );
}
