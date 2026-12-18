import { useState, useRef, useCallback, useEffect } from "react";
import { Textarea } from "@/components/ui/textarea";
import { useIsMobile } from "@/hooks/use-mobile";
import { Button } from "@/components/ui/button";
import { Send, StickyNote, Paperclip, Keyboard, Sparkles, Loader2, Languages } from "lucide-react";
import { MacroPicker } from "./MacroPicker";
import { TemplatePicker } from "./TemplatePicker";
import { ComposerCatalogButton } from "./catalog-picker/ComposerCatalogButton";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { useComposerAI } from "@/hooks/useComposerAI";
import { useSendAttachment } from "@/hooks/useSendAttachment";
import { MAX_ATTACHMENT_BYTES, attachmentKind, fileMime, formatBytes } from "@/lib/chat-attachments";
import { AttachMenu } from "./attachments/AttachMenu";
import { AttachmentPreview } from "./attachments/AttachmentPreview";

interface ChatComposerProps {
  /** Se devolver uma promessa que falha, o texto volta para a caixa (antes sumia e parecia enviado). */
  onSend: (content: string, direction: string) => void | Promise<unknown>;
  disabled?: boolean;
  contactName?: string;
  channelProvider?: 'evolution' | 'meta' | null;
  channelWabaId?: string | null;
  channelPhoneNumberId?: string | null;
  conversationId?: string | null;
  contactPhone?: string;
  integrationId?: string | null;
  /** status do número da conversa (o catálogo fica desligado com o número desconectado) */
  channelStatus?: "connected" | "disconnected" | null;
}

export function ChatComposer({ onSend, disabled, contactName, channelProvider, channelWabaId, channelPhoneNumberId, conversationId, contactPhone, integrationId, channelStatus }: ChatComposerProps) {
  const { tenantId } = useAuth();
  const [text, setText] = useState('');
  const [isNote, setIsNote] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [attachment, setAttachment] = useState<File | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const isMobile = useIsMobile();
  const sendAttachment = useSendAttachment();
  const fillFromAI = useCallback((value: string) => { setText(value); textareaRef.current?.focus(); }, []);
  const { suggest: handleAISuggest, translate: handleTranslate, isSuggesting, isTranslating } = useComposerAI(conversationId, tenantId, fillFromAI);

  /** Arquivo escolhido (menu, arrastar ou colar): fica na prévia até apertar enviar. */
  const pickFile = useCallback((file: File) => {
    // foto grande é reduzida antes de subir; o resto tem de caber nos 16 MB
    if (attachmentKind(fileMime(file)) !== 'image' && file.size > MAX_ATTACHMENT_BYTES) {
      toast.error(`Arquivo de ${formatBytes(file.size)}: o limite é 16 MB`, { description: 'Para vídeo, grave um mais curto.' });
      return;
    }
    setAttachment(file);
    textareaRef.current?.focus();
  }, []);

  const handleSend = useCallback(() => {
    const trimmed = text.trim();
    if (attachment && conversationId) {
      if (isNote) { toast.info('Nota interna não leva anexo. Tire o anexo ou volte para mensagem.'); return; }
      const file = attachment;
      const audio = attachmentKind(fileMime(file)) === 'audio'; // áudio do WhatsApp não tem legenda: o texto vai depois
      setAttachment(null);
      setText('');
      sendAttachment.mutateAsync({ conversationId, file, caption: audio ? '' : trimmed }).then(
        () => { if (audio && trimmed) Promise.resolve(onSend(trimmed, 'outbound')).catch(() => setText((cur) => cur || trimmed)); },
        () => { setAttachment((cur) => cur ?? file); setText((cur) => cur || trimmed); }, // não saiu: volta tudo para a caixa
      );
      return;
    }
    if (!trimmed) return;
    setText('');
    textareaRef.current?.focus();
    // não foi enviada: o texto volta para a caixa (o motivo aparece no aviso de erro do envio)
    Promise.resolve(onSend(trimmed, isNote ? 'internal_note' : 'outbound')).catch(() => setText((cur) => cur || trimmed));
  }, [text, isNote, onSend, attachment, conversationId, sendAttachment]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Enter envia no computador; no celular ele quebra a linha (enviar fica no botão), para não mandar mensagem sem querer
    if (e.key === 'Enter' && !e.shiftKey && !isMobile) {
      e.preventDefault();
      handleSend();
    }
    // Escape to clear / toggle note
    if (e.key === 'Escape') {
      if (text.trim()) {
        setText('');
      } else if (isNote) {
        setIsNote(false);
      }
    }
  };

  // Global keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // '/' to focus composer (when not already focused)
      if (e.key === '/' && document.activeElement?.tagName !== 'TEXTAREA' && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault();
        textareaRef.current?.focus();
      }
      // Ctrl+Shift+N to toggle note mode
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'N') {
        e.preventDefault();
        setIsNote(prev => !prev);
        textareaRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const handleMacroSelect = useCallback((content: string) => {
    setText(content);
    textareaRef.current?.focus();
  }, []);

  // Drag & drop file handling
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (disabled || !conversationId) return;
    const file = e.dataTransfer.files?.[0]; // um arquivo por vez
    if (file) pickFile(file);
  }, [pickFile, disabled, conversationId]);

  // Ctrl+V de uma foto (print, imagem copiada) vira anexo
  // (texto copiado de planilha/Word vem com uma imagem junto: aí vale o texto, que é o que a pessoa quis colar)
  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const file = e.clipboardData.files?.[0];
    if (!file || disabled || !conversationId || e.clipboardData.getData('text/plain').trim()) return;
    e.preventDefault();
    pickFile(file);
  }, [pickFile, disabled, conversationId]);

  const showMetaTemplates = channelProvider === 'meta' && channelWabaId;

  return (
    <div
      className={cn("border-t bg-card relative transition-colors", isDragOver && "bg-primary/5 border-primary/30")}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Drag overlay */}
      {isDragOver && (
        <div className="absolute inset-0 flex items-center justify-center bg-primary/5 border-2 border-dashed border-primary/30 rounded-lg z-10 pointer-events-none">
          <div className="flex items-center gap-2 text-primary text-sm font-medium">
            <Paperclip className="h-5 w-5" />
            Solte o arquivo aqui
          </div>
        </div>
      )}

      {/* Note indicator */}
      {isNote && (
        <div className="flex items-center gap-1.5 px-3 pt-2 text-amber-600 dark:text-amber-400">
          <StickyNote className="h-3.5 w-3.5" />
          <span className="text-xs font-medium">Nota interna — não será enviada ao cliente</span>
          <span className="text-[10px] text-muted-foreground ml-auto">Ctrl+Shift+N</span>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex items-center gap-0.5 px-2 pt-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              type="button"
              onClick={() => setIsNote(!isNote)}
              className={cn(
                "h-9 w-9 md:h-7 md:w-7",
                isNote && "text-amber-600 bg-amber-100 dark:bg-amber-900/30"
              )}
            >
              <StickyNote className="h-3.5 w-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">{isNote ? "Voltar para mensagem (Ctrl+Shift+N)" : "Nota interna (Ctrl+Shift+N)"}</TooltipContent>
        </Tooltip>

        <MacroPicker onSelect={handleMacroSelect} contactName={contactName} />

        {showMetaTemplates && conversationId && (
          <TemplatePicker
            wabaId={channelWabaId || null}
            phoneNumberId={channelPhoneNumberId || null}
            toPhone={contactPhone || ''}
            conversationId={conversationId}
          />
        )}

        <ComposerCatalogButton
          conversationId={conversationId}
          integrationId={integrationId}
          contactPhone={contactPhone}
          channelStatus={channelStatus}
          onSendNote={(note) => { Promise.resolve(onSend(note, 'internal_note')).catch(() => { /* o erro já aparece no aviso do envio */ }); }}
        />

        <AttachMenu onPick={pickFile} disabled={disabled || isNote || !conversationId || sendAttachment.isPending} isMobile={isMobile} />

        {/* AI divider */}
        <div className="w-px h-4 bg-border mx-0.5" />

        {/* AI Suggest */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className={cn("h-9 w-9 md:h-7 md:w-7", isSuggesting && "text-primary")}
              onClick={handleAISuggest}
              disabled={isSuggesting || !conversationId}
            >
              {isSuggesting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">Sugerir resposta com IA</TooltipContent>
        </Tooltip>

        {/* Translate */}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9 md:h-7 md:w-7"
              onClick={handleTranslate}
              disabled={isTranslating || !conversationId}
            >
              {isTranslating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Languages className="h-3.5 w-3.5" />}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" className="text-xs">Traduzir última mensagem</TooltipContent>
        </Tooltip>

        {/* Keyboard shortcut hint */}
        <div className="ml-auto hidden md:flex items-center gap-1 text-[10px] text-muted-foreground/50">
          <Keyboard className="h-3 w-3" />
          <span>/</span>
        </div>
      </div>

      {attachment && <AttachmentPreview file={attachment} sending={false} onRemove={() => setAttachment(null)} metaChannel={channelProvider === 'meta'} />}
      {sendAttachment.isPending && sendAttachment.variables && (
        <AttachmentPreview file={sendAttachment.variables.file} sending onRemove={() => {}} progress={sendAttachment.progress} onCancel={sendAttachment.cancel} />
      )}

      {/* Input area */}
      <div className="composer-safe-bottom flex gap-2 items-end px-3 pt-1">
        <Textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={attachment && !isNote ? (attachmentKind(fileMime(attachment)) === 'audio' ? "Mensagem (vai depois do áudio)" : "Legenda (opcional)") : isNote ? (isMobile ? "Nota interna..." : "Escreva uma nota interna... (Esc para cancelar)") : (isMobile ? "Mensagem" : "Digite uma mensagem... (/ para focar)")}
          disabled={disabled}
          className={cn(
            "min-h-[40px] max-h-[120px] min-w-0 resize-none text-base md:text-sm transition-colors",
            isNote && "border-amber-300 dark:border-amber-700 bg-amber-50/50 dark:bg-amber-900/10"
          )}
          rows={1}
        />
        <Button
          size="icon"
          onClick={handleSend}
          disabled={disabled || (!text.trim() && !attachment) || sendAttachment.isPending}
          className={cn("shrink-0 h-11 w-11 md:h-9 md:w-9 transition-all", (text.trim() || attachment) && "shadow-sm")}
          aria-label={attachment ? "Enviar anexo" : "Enviar mensagem"}
        >
          <Send className="h-4 w-4" />
        </Button>
      </div>

    </div>
  );
}
