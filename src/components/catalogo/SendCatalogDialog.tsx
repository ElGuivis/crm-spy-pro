import { useState } from "react";
import { Send, Phone, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toCatalogPayload } from "./sendCatalogChunks";
import { useAuth } from "@/contexts/AuthContext";
import { useCatalogSend } from "@/contexts/CatalogSendContext";
import { useToast } from "@/hooks/use-toast";
import type { CatalogProduct } from "./catalogoHelpers";
import { previewCaption } from "./catalogCaption";
import { useWhatsAppNumbers } from "./useWhatsAppNumbers";

interface SendCatalogDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  products: CatalogProduct[];
  integrationId: string;
  onSuccess: () => void;
}

/** Acima disso o WhatsApp pode restringir o número (muitas imagens seguidas para a mesma pessoa). */
const MANY_PRODUCTS = 20;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function OptionRow({ id, label, hint, checked, onChange }: { id: string; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex min-h-10 items-center justify-between gap-3">
      <Label htmlFor={id} className="leading-tight">
        {label}
        {hint && <span className="block text-xs font-normal text-muted-foreground">{hint}</span>}
      </Label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

/** Envio pelo menu Catálogo WhatsApp: número do cliente digitado, número da loja escolhido quando há mais de um. */
export function SendCatalogDialog({ open, onOpenChange, products, integrationId, onSuccess }: SendCatalogDialogProps) {
  const { tenantId } = useAuth();
  const { toast } = useToast();
  const [phone, setPhone] = useState("");
  const [includePrice, setIncludePrice] = useState(true);
  const [includeSizes, setIncludeSizes] = useState(true);
  const [includeCode, setIncludeCode] = useState(false);
  const [joinPhotos, setJoinPhotos] = useState(true);
  const [numberId, setNumberId] = useState<string | null>(null);
  const { data: numbers = [], isLoading: numbersLoading } = useWhatsAppNumbers(open);
  const { start, running } = useCatalogSend();

  const connected = numbers.filter(n => n.status === "connected");
  // com 2+ números conectados a pessoa escolhe (o servidor também pergunta); com um só conectado, é ele
  const number = numbers.find(n => n.id === numberId)
    ?? (numbers.length === 1 ? numbers[0] : connected.length === 1 ? connected[0] : null);
  const numberProblem = numbersLoading ? null
    : !numbers.length ? "Nenhum número de WhatsApp cadastrado. Conecte um em Integrações."
    : number && number.status !== "connected" ? `O número "${number.name}" está desconectado. Reconecte pelo QR Code em Integrações para enviar.`
    : !connected.length ? "Nenhum número de WhatsApp conectado. Reconecte pelo QR Code em Integrações."
    : null;
  const needsChoice = numbers.length > 1 && !number;

  const tokenCost = products.length;
  const photoTotal = products.reduce((n, p) => n + (p.sendImages?.length ?? 1), 0);
  const hasMultiPhotos = products.some((p) => (p.sendImages?.length ?? 1) > 1);
  const caption = previewCaption(products[0], { includePrice, includeSizes, includeCode });
  const canSend = !running && !!phone.trim() && !numberProblem && !needsChoice && !numbersLoading;

  const handleSend = () => {
    if (!phone.trim()) {
      toast({ title: "Número obrigatório", description: "Informe o número de WhatsApp do cliente.", variant: "destructive" });
      return;
    }
    if (!tenantId || !canSend) return;
    // O envio roda no popup global (progresso, minimizar, interromper e reenviar o que falhar)
    const started = start({
      base: {
        tenant_id: tenantId, integration_id: integrationId, phone: phone.trim(),
        ...(number ? { whatsapp_integration_id: number.id } : {}),
        include_price: includePrice, include_sizes: includeSizes, include_code: includeCode,
        photo_layout: joinPhotos ? "collage" : "separate",
      },
      products: products.map(toCatalogPayload),
      collage: joinPhotos,
      label: phone.trim(),
    });
    if (started) onSuccess();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader className="text-left">
          <DialogTitle>Enviar catálogo pelo WhatsApp</DialogTitle>
          <DialogDescription>
            {plural(products.length, "produto", "produtos")}, {plural(photoTotal, "foto", "fotos")}. Custo: {plural(tokenCost, "token", "tokens")} (1 por produto).
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1">
          {numbers.length > 1 && (
            <div className="space-y-1.5">
              <Label htmlFor="catalog-wa-number">Enviar pelo número</Label>
              <Select value={number?.id ?? ""} onValueChange={setNumberId}>
                <SelectTrigger id="catalog-wa-number" className="min-h-10"><SelectValue placeholder="Escolha o número da loja" /></SelectTrigger>
                <SelectContent>
                  {numbers.map(n => (
                    <SelectItem key={n.id} value={n.id}>{n.name}{n.status === "connected" ? "" : " (desconectado)"}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          {numberProblem && (
            <p role="alert" className="flex gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-2.5 text-sm text-destructive">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{numberProblem}
            </p>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="phone">Número do cliente</Label>
            <div className="relative">
              <Phone className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input id="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="(11) 99999-9999" value={phone} onChange={e => setPhone(e.target.value)} className="pl-9" />
            </div>
            <p className="text-xs text-muted-foreground">Com DDD. Pode incluir ou não o +55.</p>
          </div>

          <div className="divide-y">
            <OptionRow id="include-price" label="Preço na legenda" checked={includePrice} onChange={setIncludePrice} />
            <OptionRow id="include-sizes" label="Incluir tamanhos disponíveis" hint="Só os tamanhos com estoque" checked={includeSizes} onChange={setIncludeSizes} />
            <OptionRow id="include-code" label="Código (SKU)" checked={includeCode} onChange={setIncludeCode} />
            {hasMultiPhotos && (
              <OptionRow id="join-photos" label="Juntar as fotos de cada produto" hint="Uma imagem só com a legenda. Desligado, cada foto vai numa mensagem." checked={joinPhotos} onChange={setJoinPhotos} />
            )}
          </div>

          {products.length > MANY_PRODUCTS && (
            <p className="flex gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 p-2.5 text-sm text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              São {products.length} produtos. Muitas imagens seguidas para a mesma pessoa podem fazer o WhatsApp restringir o número: prefira até {MANY_PRODUCTS} por vez.
            </p>
          )}

          <div className="space-y-1 rounded-lg border bg-muted/50 p-3">
            <p className="text-xs font-medium text-muted-foreground">Prévia da legenda{products.length > 1 ? " (1º produto)" : ""}</p>
            <p className="whitespace-pre-line break-words text-sm">{caption.join("\n")}</p>
          </div>
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" className="min-h-10" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button onClick={handleSend} disabled={!canSend} className="min-h-10 gap-2">
            <Send className="h-4 w-4" aria-hidden />
            {running ? "Envio em andamento..." : `Enviar (${plural(tokenCost, "token", "tokens")})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
