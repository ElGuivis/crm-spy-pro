import { useCallback, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { getErrorMessage } from '@/lib/error-message';
import { UploadCancelled, uploadWithProgress } from '@/components/atendimentos/attachments/uploadWithProgress';
import { MAX_ATTACHMENT_BYTES, fileMime, formatBytes, shrinkImage, storageExt } from '@/lib/chat-attachments';

interface SendAttachmentVars {
  conversationId: string;
  file: File;
  /** Legenda (vai junto da foto, vídeo ou documento). */
  caption: string;
}

/** Motivo que a função devolve no corpo (sem tokens, arquivo fora da pasta...). */
async function invokeError(error: unknown): Promise<string> {
  let msg = getErrorMessage(error);
  try {
    const ctx = (error as { context?: Response }).context;
    const body = ctx ? await ctx.json() : null;
    if (body?.error) msg = body.error;
  } catch { /* mantém a mensagem padrão */ }
  return msg;
}

/**
 * Mesma tentativa = mesmo arquivo no Storage e mesmo client_message_id. Se a resposta do envio se perder e o
 * atendente apertar enviar de novo, o send-message reconhece o id e não cria (nem cobra) outra mensagem.
 */
interface Attempt { conversationId: string; ready: File; path: string; mime: string; clientMessageId: string; uploaded: boolean }
const attempts = new WeakMap<File, Attempt>();

async function prepare(tenantId: string, conversationId: string, file: File): Promise<Attempt> {
  const known = attempts.get(file);
  if (known && known.conversationId === conversationId) return known;
  const ready = await shrinkImage(file);
  if (ready.size === 0) throw new Error('O arquivo está vazio.');
  if (ready.size > MAX_ATTACHMENT_BYTES) {
    throw new Error(`Arquivo de ${formatBytes(ready.size)}: o limite é 16 MB. Para vídeo, grave um mais curto.`);
  }
  const attempt: Attempt = {
    conversationId, ready, mime: fileMime(ready), clientMessageId: crypto.randomUUID(), uploaded: false,
    path: `${tenantId}/${conversationId}/out/${crypto.randomUUID()}.${storageExt(ready)}`,
  };
  attempts.set(file, attempt);
  return attempt;
}

/**
 * Envia um anexo na conversa: sobe o arquivo no bucket privado chat-media (pasta <loja>/<conversa>/out/) e chama
 * o send-message, que enfileira o envio pelo WhatsApp (1 token, como uma mensagem de texto).
 */
export function useSendAttachment() {
  const queryClient = useQueryClient();
  const { tenantId, user } = useAuth();
  /** null = não está subindo; 0–100 = subindo o arquivo (depois de 100 vem o envio, rápido, sem cancelar). */
  const [progress, setProgress] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  /** Cancela o upload em andamento: nada vira mensagem e o arquivo não fica no Storage. */
  const cancel = useCallback(() => abortRef.current?.abort(), []);

  const mutation = useMutation({
    mutationFn: async ({ conversationId, file, caption }: SendAttachmentVars) => {
      if (!tenantId || !user) throw new Error('Sessão expirada. Entre de novo.');
      const attempt = await prepare(tenantId, conversationId, file);
      const { ready, mime, path } = attempt;
      if (!attempt.uploaded) {
        const controller = new AbortController();
        abortRef.current = controller;
        setProgress(0);
        try {
          const upError = await uploadWithProgress({
            bucket: 'chat-media', path, file: ready, contentType: mime, signal: controller.signal, onProgress: setProgress,
          });
          // "já existe" = a 1ª tentativa subiu e só a resposta se perdeu
          if (upError && !/exists|duplicate/i.test(upError)) throw new Error(`Não foi possível subir o arquivo: ${upError}`);
          attempt.uploaded = true;
        } catch (err) {
          if (err instanceof UploadCancelled) {
            // se o arquivo chegou a subir antes do cancelamento, apaga; a próxima tentativa começa com caminho novo
            attempts.delete(file);
            void supabase.storage.from('chat-media').remove([path]);
          }
          throw err;
        } finally {
          abortRef.current = null;
          setProgress(null);
        }
      }

      const { data, error } = await supabase.functions.invoke('send-message', {
        body: {
          conversation_id: conversationId,
          content: caption,
          direction: 'outbound',
          client_message_id: attempt.clientMessageId,
          sender_id: user.id,
          sender_name: user.user_metadata?.full_name || user.email || 'Atendente',
          attachment: { path, mime, name: ready.name, size: ready.size },
        },
      });
      if (error) throw new Error(await invokeError(error));
      if (data?.error) throw new Error(data.error);
      return data;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['atendimentos-conversations'] });
    },
    onError: (err) => {
      if (err instanceof UploadCancelled) { toast.info('Envio do anexo cancelado'); return; }
      toast.error('Anexo não enviado', { description: getErrorMessage(err) || 'Tente de novo.' });
    },
    onSettled: (_data, _err, { conversationId }) => {
      queryClient.invalidateQueries({ queryKey: ['atendimentos-messages', conversationId] });
    },
  });

  return { ...mutation, progress, cancel };
}
