import { useEffect, useState } from 'react';
import { FileText, Film, Loader2, Music, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { KIND_LABEL, attachmentKind, fileMime, formatBytes } from '@/lib/chat-attachments';

interface AttachmentPreviewProps {
  file: File;
  sending: boolean;
  onRemove: () => void;
}

const ICON = { video: Film, audio: Music, document: FileText } as const;

/** Anexo escolhido, antes de enviar: miniatura (foto) ou ícone, nome, tamanho e o X para tirar. */
export function AttachmentPreview({ file, sending, onRemove }: AttachmentPreviewProps) {
  const kind = attachmentKind(fileMime(file));
  const [thumb, setThumb] = useState<string | null>(null);

  useEffect(() => {
    if (kind !== 'image') return;
    const url = URL.createObjectURL(file);
    setThumb(url);
    return () => URL.revokeObjectURL(url);
  }, [file, kind]);

  const Icon = kind === 'image' ? null : ICON[kind];

  return (
    <div className="mx-3 mt-2 flex items-center gap-3 rounded-lg border bg-muted/40 p-2" aria-live="polite">
      <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
        {kind === 'image' && thumb ? (
          <img src={thumb} alt="" className="h-full w-full object-cover" />
        ) : Icon ? (
          <Icon className="h-5 w-5 text-muted-foreground" aria-hidden />
        ) : null}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{file.name || KIND_LABEL[kind]}</p>
        <p className="text-xs text-muted-foreground">
          {sending ? 'Enviando…' : `${KIND_LABEL[kind]} · ${formatBytes(file.size)}`}
          {!sending && (kind === 'audio' ? ' · o texto vai numa mensagem separada' : ' · o texto vira a legenda')}
        </p>
      </div>
      {sending ? (
        <Loader2 className="mr-2 h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label="Enviando" />
      ) : (
        <Button variant="ghost" size="icon" type="button" className="h-9 w-9 shrink-0 md:h-8 md:w-8" onClick={onRemove} aria-label="Tirar o anexo">
          <X className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
}
