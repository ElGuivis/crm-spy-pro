/**
 * Anexo do atendente no chat (17/12/2026): validação do caminho, tipo do arquivo e pedido para a Evolution/Meta.
 * Rodar: deno test --no-check supabase/functions/tests/chat-attachment.test.ts
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  attachmentKind, evolutionFileName, evolutionMediaBody, MAX_ATTACHMENT_BYTES, messageTypeFor, metaMediaBody,
  parseAttachment, placeholderFor, queuedMediaOf, safeFileName,
} from "../_shared/chat-attachment.ts";

const T = "bfbf95be-2ce9-47b5-82b1-c9677f42a5a8";
const C = "11111111-2222-3333-4444-555555555555";
const P = `${T}/${C}/out/9f1c2e1a-0000-4000-8000-000000000001`;

Deno.test("tipo do arquivo: foto, vídeo (mov do iPhone incluso), áudio e o resto como documento", () => {
  assertEquals(attachmentKind("image/jpeg"), "image");
  assertEquals(attachmentKind("IMAGE/PNG"), "image");
  assertEquals(attachmentKind("image/heic"), "document");
  assertEquals(attachmentKind("video/mp4"), "video");
  assertEquals(attachmentKind("video/quicktime"), "video");
  assertEquals(attachmentKind("video/webm"), "document");
  assertEquals(attachmentKind("audio/mpeg"), "audio");
  assertEquals(attachmentKind("audio/wav"), "document");
  assertEquals(attachmentKind("application/pdf"), "document");
  assertEquals(messageTypeFor("document"), "file");
  assertEquals(messageTypeFor("image"), "image");
});

Deno.test("caminho só da pasta da conversa; sem subpasta, outra loja ou outra conversa", () => {
  const ok = parseAttachment({ path: `${P}.jpg`, mime: "image/jpeg", name: "foto.jpg", size: 1000 }, T, C);
  assert(ok.ok);
  if (ok.ok) assertEquals(ok.media, { path: `${P}.jpg`, kind: "image", mime: "image/jpeg", file_name: "foto.jpg" });
  for (const path of [
    `afd8c13f-9ba7-4bcb-a841-bc964ce1969f/${C}/out/x.jpg`, // outra loja
    `${T}/99999999-2222-3333-4444-555555555555/out/x.jpg`, // outra conversa
    `${T}/${C}/x.jpg`, // fora de out/
    `${T}/${C}/out/a/x.jpg`, // subpasta
    `${T}/${C}/out/../x.jpg`,
    `${T}/${C}/out/`,
  ]) assertEquals(parseAttachment({ path, mime: "image/jpeg" }, T, C).ok, false, path);
  assertEquals(parseAttachment({ path: `${P}.jpg`, mime: "nada" }, T, C).ok, false);
  assertEquals(parseAttachment({ path: `${P}.jpg`, mime: "image/jpeg", size: MAX_ATTACHMENT_BYTES + 1 }, T, C).ok, false);
  assertEquals(parseAttachment(null, T, C).ok, false);
  const withParams = parseAttachment({ path: `${P}.ogg`, mime: "audio/ogg; codecs=opus" }, T, C);
  assert(withParams.ok && withParams.media.kind === "audio" && withParams.media.mime === "audio/ogg");
});

Deno.test("nome do arquivo: sem pasta nem caractere estranho, sempre com extensão", () => {
  assertEquals(safeFileName("C:\\Users\\x\\Boleto Março.pdf", "application/pdf"), "Boleto Março.pdf");
  assertEquals(safeFileName("../../etc/passwd", "text/plain"), "passwd.txt");
  assertEquals(safeFileName("", "application/pdf"), "arquivo.pdf");
  assertEquals(safeFileName("planilha", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"), "planilha.xlsx");
  assertEquals(safeFileName("a<b>:c?.txt", "text/plain"), "abc.txt");
  assert(safeFileName("x".repeat(300), "application/pdf").length <= 124);
});

Deno.test("Evolution: o nome define o tipo (foto .jpg, vídeo .mp4), legenda só fora do áudio", () => {
  const img = { path: `${P}.png`, kind: "image" as const, mime: "image/png", file_name: "print.png" };
  assertEquals(evolutionMediaBody("5511999999999", img, "https://x/sign", " Olha só "), {
    number: "5511999999999", mediatype: "image", media: "https://x/sign", fileName: "imagem.jpg", caption: "Olha só",
  });
  const mov = { path: `${P}.mov`, kind: "video" as const, mime: "video/quicktime", file_name: "IMG_1.MOV" };
  assertEquals(evolutionFileName(mov.kind, mov.mime, mov.file_name), "video.mp4");
  const audio = { path: `${P}.m4a`, kind: "audio" as const, mime: "audio/x-m4a", file_name: "voz.m4a" };
  const ab = evolutionMediaBody("5511999999999", audio, "https://x/sign", "não vai");
  assertEquals(ab.fileName, "audio.m4a");
  assertEquals("caption" in ab, false);
  const doc = { path: `${P}.pdf`, kind: "document" as const, mime: "application/pdf", file_name: "Boleto.pdf" };
  const db = evolutionMediaBody("5511999999999", doc, "https://x/sign", "");
  assertEquals(db.fileName, "Boleto.pdf");
  assertEquals("caption" in db, false);
});

Deno.test("Meta: mídia por link, documento com nome", () => {
  const doc = { path: `${P}.pdf`, kind: "document" as const, mime: "application/pdf", file_name: "Boleto.pdf" };
  assertEquals(metaMediaBody("5511999999999", doc, "https://x/sign", "segue"), {
    messaging_product: "whatsapp", to: "5511999999999", type: "document",
    document: { link: "https://x/sign", caption: "segue", filename: "Boleto.pdf" },
  });
});

Deno.test("fila: lê o anexo guardado e ignora item só de texto ou torto", () => {
  const m = { path: `${P}.jpg`, kind: "image", mime: "image/jpeg", file_name: "a.jpg" };
  assertEquals(queuedMediaOf(m), m);
  assertEquals(queuedMediaOf(undefined), null);
  assertEquals(queuedMediaOf({ ...m, kind: "sticker" }), null);
  assertEquals(queuedMediaOf({ path: 1 }), null);
  assertEquals(placeholderFor("image", ""), "[Imagem]");
  assertEquals(placeholderFor("document", "Boleto.pdf"), "Boleto.pdf");
});
