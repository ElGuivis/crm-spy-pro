import { useId, useMemo, useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { buildTaggedLink, LINK_PLACES, utmSlug } from "@/lib/sales-origin";

const OTHER = "__other";

/**
 * Link da loja com etiqueta para o que o lojista posta à mão (bio, stories, status, perfil do Google).
 * O valor da etiqueta é o que a loja grava no pedido e o que aparece nesta aba como canal.
 */
export function TaggedLinkBuilder({ storeUrl }: { storeUrl: string | null }) {
  const id = useId();
  const [place, setPlace] = useState<string>(LINK_PLACES[0].value);
  const [otherName, setOtherName] = useState("");
  const [page, setPage] = useState("");
  const [copied, setCopied] = useState(false);

  const tag = useMemo(() => {
    if (place !== OTHER) {
      const p = LINK_PLACES.find((x) => x.value === place) ?? LINK_PLACES[0];
      return { campaign: p.value, source: p.source, medium: p.medium };
    }
    const slug = utmSlug(otherName);
    return slug ? { campaign: slug, source: "outro", medium: "link" } : null;
  }, [place, otherName]);

  const link = storeUrl && tag ? buildTaggedLink(storeUrl, page, tag) : null;
  const pageError = storeUrl && tag && page.trim() !== "" && !link;

  const copy = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      toast.success("Link copiado");
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Não deu para copiar. Selecione o link e copie à mão.");
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium">Link com etiqueta para postar</CardTitle>
        <p className="text-xs text-muted-foreground">
          Use este link onde você divulga a loja. Quem comprar depois de clicar aparece aqui com o canal certo.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {!storeUrl ? (
          <p className="text-sm text-muted-foreground">Informe o endereço da loja em Integrações (Loja Integrada) para montar o link.</p>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-place`} className="text-xs">Onde você vai postar</Label>
                <Select value={place} onValueChange={(v) => { setPlace(v); setCopied(false); }}>
                  <SelectTrigger id={`${id}-place`} className="h-9 text-sm"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {LINK_PLACES.map((p) => <SelectItem key={p.value} value={p.value} className="text-sm">{p.label}</SelectItem>)}
                    <SelectItem value={OTHER} className="text-sm">Outro lugar</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              {place === OTHER && (
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-other`} className="text-xs">Nome do lugar</Label>
                  <Input id={`${id}-other`} className="h-9" value={otherName} maxLength={60} placeholder="Ex.: TikTok"
                    onChange={(e) => { setOtherName(e.target.value); setCopied(false); }} />
                </div>
              )}
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor={`${id}-page`} className="text-xs">Página da loja (opcional)</Label>
                <Input id={`${id}-page`} className="h-9" value={page} placeholder={`Vazio = página inicial. Ex.: ${storeUrl.replace(/\/$/, "")}/camisetas`}
                  aria-invalid={pageError ? true : undefined} aria-describedby={pageError ? `${id}-page-error` : undefined}
                  onChange={(e) => { setPage(e.target.value); setCopied(false); }} />
                {pageError && <p id={`${id}-page-error`} className="text-xs text-destructive">Cole um endereço da sua loja ({storeUrl.replace(/^https?:\/\//, "")}). A etiqueta só é gravada nas páginas dela.</p>}
              </div>
            </div>

            {link && (
              <div className="flex flex-col gap-2 rounded-md border bg-muted/40 p-3 sm:flex-row sm:items-center">
                <code className="min-w-0 flex-1 break-all text-xs text-foreground">{link}</code>
                <Button size="sm" variant="outline" className="shrink-0 gap-1.5" onClick={copy}>
                  {copied ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
                  {copied ? "Copiado" : "Copiar link"}
                </Button>
              </div>
            )}
            {tag && <p className="text-xs text-muted-foreground">Nesta aba, as vendas desse link aparecem como etiqueta <span className="font-medium text-foreground">{tag.campaign}</span>.</p>}
          </>
        )}
      </CardContent>
    </Card>
  );
}
