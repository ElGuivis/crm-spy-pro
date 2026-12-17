import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { thumbUrl } from "@/components/catalogo/catalogoHelpers";

interface MessageMediaProps {
  path: string;
  contentType: string;
}

/**
 * Foto de produto enviada pelo Catálogo WhatsApp: link público da loja (CDN da Loja Integrada, foto do Bling
 * ou nosso Storage público). Outros links (ex.: mídia cifrada do WhatsApp, mmg.whatsapp.net) não abrem no navegador.
 */
const PUBLIC_PRODUCT_PHOTO = /^https:\/\/(cdn\.awsli\.com\.br\/|orgbling\.s3\.amazonaws\.com\/|api\.spypro\.com\.br\/storage\/v1\/object\/public\/)/i;

/** Mídia da conversa no bucket privado chat-media: a do cliente (o webhook grava o caminho) e o anexo do atendente (<loja>/<conversa>/out/). */
export function MessageMedia({ path, contentType }: MessageMediaProps) {
  const isUrl = path.startsWith("http");
  const { data: url } = useQuery({
    queryKey: ["chat-media-url", path],
    queryFn: async () => {
      const { data, error } = await supabase.storage.from("chat-media").createSignedUrl(path, 3600);
      if (error) throw error;
      return data.signedUrl;
    },
    staleTime: 1000 * 60 * 50,
    enabled: !isUrl,
  });

  if (isUrl) {
    if (contentType !== "image" || !PUBLIC_PRODUCT_PHOTO.test(path)) return null;
    return (
      <a href={path} target="_blank" rel="noreferrer">
        <img src={thumbUrl(path, 400)} alt="Foto do produto enviada" className="max-h-64 max-w-full rounded mb-1" loading="lazy" />
      </a>
    );
  }
  if (!url) return <div className="h-24 w-40 rounded bg-muted/60 animate-pulse mb-1" />;

  if (contentType === "image") return <a href={url} target="_blank" rel="noreferrer"><img src={url} alt="Imagem" className="max-h-64 max-w-full rounded mb-1" loading="lazy" /></a>;
  if (contentType === "audio") return <audio controls src={url} className="max-w-full mb-1" preload="none" />;
  if (contentType === "video") return <video controls playsInline src={url} className="max-h-64 max-w-full rounded mb-1" preload="metadata" />;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-sm underline mb-1">
      <FileText className="h-4 w-4" /> Abrir arquivo
    </a>
  );
}
