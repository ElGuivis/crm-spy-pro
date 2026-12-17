/**
 * O tipo do anexo do chat (foto, vídeo, áudio, documento) é decidido em dois lugares: a tela
 * (src/lib/chat-attachments.ts, que avisa "o texto vai numa mensagem separada" no áudio) e a função
 * (supabase/functions/_shared/chat-attachment.ts, que manda pela Evolution). Este teste confere que batem.
 * Rodar: deno test --no-check scripts/chat-attachment-sync.test.ts
 */
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import * as front from "../src/lib/chat-attachments.ts";
import * as edge from "../supabase/functions/_shared/chat-attachment.ts";

const MIMES = [
  "image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/svg+xml", "video/mp4", "video/3gpp",
  "video/quicktime", "video/webm", "audio/mpeg", "audio/mp3", "audio/ogg", "audio/mp4", "audio/x-m4a", "audio/aac",
  "audio/amr", "audio/wav", "application/pdf", "application/zip", "text/plain", "application/octet-stream",
];

Deno.test("tela e função classificam o anexo igual", () => {
  for (const m of MIMES) assertEquals(front.attachmentKind(m), edge.attachmentKind(m), m);
  assertEquals(front.MAX_ATTACHMENT_BYTES, edge.MAX_ATTACHMENT_BYTES);
});

Deno.test("tela: tipo pela extensão quando o navegador não diz, e extensão do arquivo guardado", () => {
  assertEquals(front.fileMime({ type: "", name: "IMG_0001.MOV" }), "video/quicktime");
  assertEquals(front.fileMime({ type: "Image/JPEG", name: "x" }), "image/jpeg");
  assertEquals(front.storageExt({ type: "image/jpeg", name: "foto.JPG" }), "jpg");
  assertEquals(front.storageExt({ type: "application/pdf", name: "boleto" }), "pdf");
  assertEquals(front.storageExt({ type: "", name: "sem tipo" }), "octet");
  assertEquals(front.formatBytes(2.5 * 1024 * 1024), "2,5 MB");
});
