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
  "audio/amr", "audio/wav", "audio/opus", "audio/x-aac", "image/heif", "application/x-zip-compressed", "application/pdf", "application/zip", "text/plain", "application/octet-stream",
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

const EXTS = [
  "jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "mp4", "mov", "3gp", "webm", "mp3", "ogg", "opus", "m4a", "aac", "amr",
  "wav", "pdf", "txt", "csv", "zip", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
];

Deno.test("toda extensão conhecida vira um tipo e o nome sem extensão volta para a mesma família", () => {
  for (const ext of EXTS) {
    const mime = front.fileMime({ type: "", name: `arquivo.${ext}` });
    assertEquals(mime === "application/octet-stream", false, ext);
    const name = edge.safeFileName("arquivo", mime); // a função devolve a extensão do tipo
    assertEquals(/\.[a-z0-9]{1,5}$/i.test(name), true, `${ext} -> ${name}`);
    const back = front.fileMime({ type: "", name });
    assertEquals(front.attachmentKind(back), front.attachmentKind(mime), `${ext} -> ${name} -> ${back}`);
  }
});

Deno.test("API da Meta: a tela avisa exatamente o que a função troca por documento", () => {
  for (const m of MIMES) {
    const kind = edge.attachmentKind(m);
    const converted = edge.kindForProvider(kind, m, "meta") !== kind;
    assertEquals(front.sentAsDocumentByMeta(m), converted, m);
    assertEquals(edge.kindForProvider(kind, m, "evolution"), kind, m);
  }
  assertEquals(edge.kindForProvider("image", "image/webp", "meta"), "document");
  assertEquals(edge.kindForProvider("video", "video/quicktime", "meta"), "document");
  assertEquals(edge.kindForProvider("image", "image/jpeg", "meta"), "image");
});
