import { useId, useState, type ChangeEvent } from 'react';
import { Camera, FileText, Image as ImageIcon, Paperclip } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

interface AttachMenuProps {
  onPick: (file: File) => void;
  disabled?: boolean;
  /** Celular: mostra "Tirar foto" (abre a câmera direto). */
  isMobile: boolean;
}

const ITEM =
  'flex w-full cursor-pointer items-center gap-3 rounded-md px-3 py-2.5 text-sm hover:bg-muted focus-within:bg-muted md:py-2';

/**
 * Botão de anexar: fotos e vídeos da galeria, documento (qualquer arquivo) e, no celular, a câmera.
 * Os campos de arquivo ficam FORA do menu (o menu fecha antes de o arquivo chegar) e cada opção é um <label>
 * ligado ao campo: o toque abre o seletor do sistema sem JavaScript no meio, o jeito que funciona no iPhone.
 */
export function AttachMenu({ onPick, disabled, isMobile }: AttachMenuProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const ids = { media: `${id}-media`, camera: `${id}-camera`, doc: `${id}-doc` };

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // o mesmo arquivo pode ser escolhido de novo
    if (file) onPick(file);
  };
  const close = () => setOpen(false);

  return (
    <>
      <input id={ids.media} type="file" accept="image/*,video/*" className="sr-only" tabIndex={-1} aria-hidden onChange={handleChange} />
      <input id={ids.camera} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-hidden onChange={handleChange} />
      <input id={ids.doc} type="file" className="sr-only" tabIndex={-1} aria-hidden onChange={handleChange} />

      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            type="button"
            className={cn('h-9 w-9 md:h-7 md:w-7', open && 'bg-muted')}
            disabled={disabled}
            aria-label="Anexar foto, vídeo ou arquivo"
            title="Anexar foto, vídeo ou arquivo"
          >
            <Paperclip className="h-3.5 w-3.5" />
          </Button>
        </PopoverTrigger>
        <PopoverContent side="top" align="start" className="w-56 p-1">
          {isMobile && (
            <label htmlFor={ids.camera} className={ITEM} onClick={close}>
              <Camera className="h-4 w-4 text-muted-foreground" aria-hidden />
              Tirar foto
            </label>
          )}
          <label htmlFor={ids.media} className={ITEM} onClick={close}>
            <ImageIcon className="h-4 w-4 text-muted-foreground" aria-hidden />
            Fotos e vídeos
          </label>
          <label htmlFor={ids.doc} className={ITEM} onClick={close}>
            <FileText className="h-4 w-4 text-muted-foreground" aria-hidden />
            Documento ou outro arquivo
          </label>
          <p className="px-3 pb-1.5 pt-1 text-[11px] text-muted-foreground">
            Até 16 MB.{!isMobile && ' Dá para arrastar o arquivo ou colar (Ctrl+V) na caixa de mensagem.'}
          </p>
        </PopoverContent>
      </Popover>
    </>
  );
}
