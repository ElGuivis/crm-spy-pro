import { useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useTokens } from "@/contexts/TokenContext";
import { useCatalogSend } from "@/contexts/CatalogSendContext";
import { useToast } from "@/hooks/use-toast";
import type { CatalogProduct } from "@/components/catalogo/catalogoHelpers";
import { toCatalogPayload } from "@/components/catalogo/sendCatalogChunks";

interface Options {
  /** loja do catálogo (Loja Integrada/Bling) */
  integrationId: string;
  contactPhone: string;
  /**
   * Conversa do Atendimento: o servidor manda pelo número de WhatsApp DA conversa, para o telefone do contato gravado
   * no banco, e grava cada produto enviado no histórico (antes saía pelo 1º número conectado da loja e só ficava a nota).
   */
  conversationId?: string;
  onSendNote: (content: string) => void;
  onSent: () => void;
}

const money = (v: number) => `R$ ${v.toFixed(2).replace(".", ",")}`;

/** Envio do catálogo dentro da conversa: o trabalho roda no popup global (CatalogSendContext), que segue ao trocar de tela. */
export function useSendCatalog({ integrationId, contactPhone, conversationId, onSendNote, onSent }: Options) {
  const { tenantId, user } = useAuth();
  const { balance } = useTokens();
  const { toast } = useToast();
  const { start, running } = useCatalogSend();
  const [includePrice, setIncludePrice] = useState(true);
  /** tamanhos com estoque na legenda ("📏 Tamanhos: P, M, G") */
  const [includeSizes, setIncludeSizes] = useState(true);
  /** código (SKU) na legenda */
  const [includeCode, setIncludeCode] = useState(false);
  /** junta as fotos de cada produto numa imagem só (colagem) com a legenda; desligado manda uma mensagem por foto */
  const [joinPhotos, setJoinPhotos] = useState(true);

  const send = (selected: CatalogProduct[]) => {
    if (!tenantId || selected.length === 0) return;
    if (balance < selected.length) {
      toast({ title: "Tokens insuficientes", description: `Você precisa de ${selected.length} tokens. Saldo: ${balance}.`, variant: "destructive" });
      return;
    }
    const byId = new Map(selected.map(p => [p.id, p]));
    const meta = user?.user_metadata as { full_name?: string } | undefined;
    const started = start({
      base: {
        tenant_id: tenantId, integration_id: integrationId, phone: contactPhone,
        ...(conversationId ? { conversation_id: conversationId } : {}),
        include_price: includePrice, include_sizes: includeSizes, include_code: includeCode,
        photo_layout: joinPhotos ? "collage" : "separate",
        sender_name: meta?.full_name || user?.email || "Atendente",
      },
      products: selected.map(toCatalogPayload),
      collage: joinPhotos,
      label: contactPhone,
      onDone: (delivered, result) => {
        // o servidor grava no histórico cada produto enviado; a nota só cobre o que ficou sem registro (servidor antigo/falha)
        const recorded = new Set(result.recorded);
        const list = delivered.filter(d => !recorded.has(String(d.id))).map(d => byId.get(d.id)).filter((p): p is CatalogProduct => !!p)
          .map(p => `• ${p.name}${p.price ? ` — ${money(p.price)}` : ""}${(p.sendImages?.length ?? 1) > 1 ? ` (${p.sendImages!.length} fotos)` : ""}`);
        if (list.length) onSendNote(`📦 Catálogo enviado (${list.length} produto${list.length > 1 ? "s" : ""}):\n${list.join("\n")}`);
      },
    });
    if (started) onSent();
  };

  return {
    sending: running, includePrice, setIncludePrice, includeSizes, setIncludeSizes, includeCode, setIncludeCode,
    joinPhotos, setJoinPhotos, send,
  };
}
