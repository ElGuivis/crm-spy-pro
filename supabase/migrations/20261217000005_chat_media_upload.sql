-- Anexo enviado pelo atendente (foto, vídeo, áudio, documento): o painel sobe o arquivo no bucket privado chat-media
-- e a função send-message enfileira o envio. Caminho: <tenant_id>/<conversation_id>/out/<uuid>.<ext>
-- Só INSERT (nome novo a cada envio, sem sobrescrever): sem UPDATE/DELETE, ninguém troca arquivo já enviado.
-- A leitura continua pela política chat_media_tenant_read (mesma loja). A função confere que a conversa é da loja.
DROP POLICY IF EXISTS "chat_media_tenant_upload" ON storage.objects;
CREATE POLICY "chat_media_tenant_upload" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'chat-media'
    AND (storage.foldername(name))[1] = (SELECT public.get_user_tenant_id((SELECT auth.uid())))::text
    AND (storage.foldername(name))[3] = 'out'
    AND array_length(storage.foldername(name), 1) = 3
  );
