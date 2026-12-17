import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { getErrorMessage } from '@/lib/error-message';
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
 * Envia um anexo na conversa: sobe o arquivo no bucket privado chat-media (pasta <loja>/<conversa>/out/) e chama
 * o send-message, que enfileira o envio pelo WhatsApp (1 token, como uma mensagem de texto).
 */
export function useSendAttachment() {
  const queryClient = useQueryClient();
  const { tenantId, user } = useAuth();

  return useMutation({
    mutationFn: async ({ conversationId, file, caption }: SendAttachmentVars) => {
      if (!tenantId || !user) throw new Error('Sessão expirada. Entre de novo.');
      const ready = await shrinkImage(file);
      if (ready.size > MAX_ATTACHMENT_BYTES) {
        throw new Error(`Arquivo de ${formatBytes(ready.size)}: o limite é 16 MB. Para vídeo, grave um mais curto.`);
      }
      const mime = fileMime(ready);
      const path = `${tenantId}/${conversationId}/out/${crypto.randomUUID()}.${storageExt(ready)}`;
      const up = await supabase.storage.from('chat-media').upload(path, ready, { contentType: mime, upsert: false });
      if (up.error) throw new Error(`Não foi possível subir o arquivo: ${up.error.message}`);

      const { data, error } = await supabase.functions.invoke('send-message', {
        body: {
          conversation_id: conversationId,
          content: caption,
          direction: 'outbound',
          client_message_id: crypto.randomUUID(),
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
      toast.error('Anexo não enviado', { description: getErrorMessage(err) || 'Tente de novo.' });
    },
    onSettled: (_data, _err, { conversationId }) => {
      queryClient.invalidateQueries({ queryKey: ['atendimentos-messages', conversationId] });
    },
  });
}
