import { cn } from "@/lib/utils";
import { Message } from "@/hooks/useAtendimentos";
import { format } from "date-fns";
import { MessageMedia } from "./MessageMedia";
import { Check, CheckCheck, Clock, AlertCircle, StickyNote, Bot } from "lucide-react";

/** Texto gravado quando a mídia veio sem legenda: com a foto/vídeo/áudio na tela, não precisa repetir. */
const MEDIA_PLACEHOLDER = /^\[(Imagem|Vídeo|Áudio|Documento)\]$/;

interface MessageBubbleProps {
  message: Message;
}

function StatusIcon({ status }: { status: string }) {
  switch (status) {
    // Só aparece no balão enviado (verde da marca): cores escuras para ler sobre o verde
    case 'queued': return <Clock role="img" aria-label="Na fila" className="h-3 w-3 text-whatsapp-foreground/70" />;
    case 'sent': return <Check role="img" aria-label="Enviada" className="h-3 w-3 text-whatsapp-foreground/70" />;
    case 'delivered': return <CheckCheck role="img" aria-label="Entregue" className="h-3 w-3 text-whatsapp-foreground/70" />;
    case 'read': return <CheckCheck role="img" aria-label="Lida" className="h-3 w-3 text-blue-900" />;
    case 'failed': return <AlertCircle role="img" aria-label="Não entregue" className="h-3 w-3 text-red-900" />;
    default: return null;
  }
}

// Avisos do sistema e notas gravados com emoji no começo (versões antigas e funções do servidor): a interface não usa emoji
const LEADING_EMOJI = /^(?:\p{Extended_Pictographic}|\uFE0F|\u200D|\s)+/u;
const withoutLeadingEmoji = (text: string) => text.replace(LEADING_EMOJI, "");

export function MessageBubble({ message }: MessageBubbleProps) {
  // Use sender_type as fallback for legacy messages where direction defaults to 'inbound'
  const isOutbound = message.direction === 'outbound' || 
    (message.direction === 'inbound' && (message.sender_type === 'agent' || message.sender_type === 'bot'));
  const isNote = message.direction === 'internal_note';
  // Automação (carrinho, notificação de pedido, cashback...) grava enviada com remetente "system": é mensagem que o
  // cliente recebeu, então vai em balão (antes virava a pílula de aviso, que cortava o texto no celular)
  const isAutomation = message.direction === 'outbound' && message.sender_type === 'system';
  const isSystem = !isAutomation && (message.direction === 'system' || message.sender_type === 'system');
  const time = format(new Date(message.created_at), 'HH:mm');

  if (isSystem) {
    return (
      <div className="flex justify-center my-2">
        <span className="max-w-[90%] text-center text-xs text-muted-foreground bg-muted px-3 py-1 rounded-2xl whitespace-pre-wrap [overflow-wrap:anywhere]">
          {withoutLeadingEmoji(message.content ?? "")}
        </span>
      </div>
    );
  }

  if (isNote) {
    return (
      <div className="flex justify-end my-1">
        <div className="max-w-[75%] rounded-lg px-3 py-2 bg-yellow-100 dark:bg-yellow-900/30 border border-yellow-300 dark:border-yellow-700">
          <div className="flex items-center gap-1 mb-0.5">
            <StickyNote className="h-3 w-3 text-yellow-700 dark:text-yellow-400" aria-hidden="true" />
            <span className="text-xs font-medium text-yellow-700 dark:text-yellow-400">Nota interna</span>
          </div>
          <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground">{withoutLeadingEmoji(message.content ?? "")}</p>
          <span className="text-xs text-muted-foreground mt-1 block text-right">{time}</span>
        </div>
      </div>
    );
  }

  return (
    <div className={cn("flex my-1", isOutbound ? "justify-end" : "justify-start")}>
      <div
        className={cn(
          "max-w-[75%] rounded-lg px-3 py-2",
          isOutbound
            ? "bg-whatsapp text-whatsapp-foreground rounded-br-sm"
            : "bg-muted text-foreground rounded-bl-sm"
        )}
      >
        {isAutomation && (
          <span className="mb-0.5 flex items-center gap-1 text-[11px] font-medium text-whatsapp-foreground/75">
            <Bot className="h-3 w-3" aria-hidden="true" /> Automação
          </span>
        )}
        {message.media_url && <MessageMedia path={message.media_url} contentType={message.content_type} />}
        {!(message.media_url && MEDIA_PLACEHOLDER.test(message.content)) && (
          <p className="text-sm whitespace-pre-wrap [overflow-wrap:anywhere]">{message.content}</p>
        )}
        {message.status === "failed" && <p className="text-xs mt-1 text-destructive-foreground/90 bg-destructive/80 rounded px-1.5 py-0.5 inline-block">Não entregue{message.error_json && typeof (message.error_json as { code?: string }).code === "string" && (message.error_json as { code?: string }).code === "recipient_unreachable" ? " (número sem WhatsApp)" : ""}</p>}
        <div className={cn("flex items-center gap-1 mt-1", isOutbound ? "justify-end" : "justify-start")}>
          <span className={cn("text-xs", isOutbound ? "text-whatsapp-foreground/75" : "text-muted-foreground")}>{time}</span>
          {isOutbound && <StatusIcon status={message.status} />}
        </div>
      </div>
    </div>
  );
}
