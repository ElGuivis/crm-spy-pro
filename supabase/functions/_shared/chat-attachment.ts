/**
 * Anexo enviado pelo atendente no chat (17/12/2026): o painel sobe o arquivo no bucket privado chat-media
 * (<tenant>/<conversa>/out/<arquivo>), o send-message valida e enfileira, o process-outbound-queue manda pela
 * Evolution (sendMedia, que baixa o arquivo por um link assinado) ou pela Meta (link).
 * Regras de tipo espelhadas em src/lib/chat-attachments.ts (teste scripts/chat-attachment-sync.test.ts).
 */

export type AttachmentKind = "image" | "video" | "audio" | "document";

/** Limite do bucket chat-media (16 MB, igual ao do WhatsApp para foto e vídeo). */
export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;

/** Fotos que a Evolution converte para JPEG (sharp). HEIC fica como documento (o iPhone já entrega JPEG no navegador). */
const IMAGE = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
/** Vídeos que o WhatsApp toca. O .mov do iPhone vai como mp4 (mesmo contêiner); outros (webm, avi) vão como documento. */
const VIDEO = new Set(["video/mp4", "video/3gpp", "video/quicktime"]);
/** Áudios que o WhatsApp toca, com a extensão que a Evolution usa para achar o tipo. wav e outros vão como documento. */
const AUDIO_EXT: Record<string, string> = {
  "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/x-m4a": "m4a",
  "audio/aac": "aac", "audio/x-aac": "aac", "audio/amr": "amr", "audio/opus": "ogg",
};
/** Extensão de documento sem nome com extensão (a Evolution acha o tipo pelo nome do arquivo). */
const DOC_EXT: Record<string, string> = {
  "application/pdf": "pdf", "text/plain": "txt", "text/csv": "csv", "application/zip": "zip",
  "application/msword": "doc", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
  "video/mp4": "mp4", "video/quicktime": "mov", "video/3gpp": "3gp",
  "image/heic": "heic", "image/heif": "heif", "video/webm": "webm", "audio/wav": "wav", "audio/x-wav": "wav",
};

export function attachmentKind(mime: string): AttachmentKind {
  const m = mime.toLowerCase();
  if (IMAGE.has(m)) return "image";
  if (VIDEO.has(m)) return "video";
  if (AUDIO_EXT[m]) return "audio";
  return "document";
}

/**
 * API oficial da Meta (provedor 'meta'): foto só JPEG/PNG, vídeo só MP4/3GP, áudio AAC/MP4/MPEG/AMR/OGG; o resto
 * (webp, gif, mov, webm...) a Meta recusa como foto/vídeo, mas aceita como DOCUMENTO. Espelhado em src/lib/chat-attachments.ts.
 */
const META_IMAGE = new Set(["image/jpeg", "image/png"]);
const META_VIDEO = new Set(["video/mp4", "video/3gpp"]);
const META_AUDIO = new Set(["audio/aac", "audio/x-aac", "audio/mp4", "audio/mpeg", "audio/mp3", "audio/amr", "audio/ogg", "audio/opus"]);

export function kindForProvider(kind: AttachmentKind, mime: string, provider: string | null | undefined): AttachmentKind {
  if (provider !== "meta") return kind;
  const m = mime.toLowerCase();
  if (kind === "image" && !META_IMAGE.has(m)) return "document";
  if (kind === "video" && !META_VIDEO.has(m)) return "document";
  if (kind === "audio" && !META_AUDIO.has(m)) return "document";
  return kind;
}

/** Coluna messages.type (o CHECK aceita file, não document). */
export function messageTypeFor(kind: AttachmentKind): "image" | "video" | "audio" | "file" {
  return kind === "document" ? "file" : kind;
}

/** Texto gravado na mensagem quando não há legenda (o mesmo que o webhook grava para a mídia do cliente). */
export function placeholderFor(kind: AttachmentKind, fileName: string): string {
  if (kind === "image") return "[Imagem]";
  if (kind === "video") return "[Vídeo]";
  if (kind === "audio") return "[Áudio]";
  return fileName || "[Documento]";
}

/** Nome mostrado ao cliente: sem pasta nem caractere de controle, até 120 letras, sempre com extensão. */
export function safeFileName(name: string | null | undefined, mime: string): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  // sem caractere de controle (código < 32) nem os proibidos em nome de arquivo
  let clean = [...base].filter((ch) => ch.charCodeAt(0) >= 32 && !'<>:"|?*'.includes(ch)).join("")
    .replace(/\s+/g, " ").trim().slice(0, 120);
  if (!clean) clean = "arquivo";
  if (!/\.[a-z0-9]{1,5}$/i.test(clean)) {
    const ext = DOC_EXT[mime.toLowerCase()] ?? AUDIO_EXT[mime.toLowerCase()] ?? mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "").slice(0, 5);
    if (ext) clean = `${clean}.${ext}`;
  }
  return clean;
}

/**
 * Nome que vai para a Evolution: ela define o tipo do arquivo pela extensão do nome (mime.lookup), então foto vira
 * .jpg (ela converte para JPEG), vídeo vira .mp4 e áudio leva a extensão certa; documento mantém o nome da pessoa.
 */
export function evolutionFileName(kind: AttachmentKind, mime: string, displayName: string): string {
  if (kind === "image") return "imagem.jpg";
  if (kind === "video") return "video.mp4";
  if (kind === "audio") return `audio.${AUDIO_EXT[mime.toLowerCase()] ?? "mp3"}`;
  return displayName;
}

/** Anexo como vai na fila (outbound_queue.payload_json.media). */
export interface QueuedMedia {
  path: string;
  kind: AttachmentKind;
  mime: string;
  file_name: string;
}

export type ParsedAttachment =
  | { ok: true; media: QueuedMedia; size: number | null }
  | { ok: false; error: string };

const MIME_RE = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;

/**
 * Valida o anexo pedido pelo painel: o caminho TEM de estar na pasta da conversa (<tenant>/<conversa>/out/),
 * senão um atendente mandaria arquivo de outra conversa ou de outra loja.
 */
export function parseAttachment(raw: unknown, tenantId: string, conversationId: string): ParsedAttachment {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Anexo inválido" };
  const a = raw as Record<string, unknown>;
  const path = typeof a.path === "string" ? a.path : "";
  const mime = typeof a.mime === "string" ? a.mime.toLowerCase().split(";")[0].trim() : "";
  const prefix = `${tenantId}/${conversationId}/out/`;
  if (!path.startsWith(prefix) || !FILE_RE.test(path.slice(prefix.length))) return { ok: false, error: "Anexo fora da pasta da conversa" };
  if (!MIME_RE.test(mime) || mime.length > 100) return { ok: false, error: "Tipo de arquivo inválido" };
  const size = typeof a.size === "number" && Number.isFinite(a.size) ? a.size : null;
  if (size !== null && size > MAX_ATTACHMENT_BYTES) return { ok: false, error: "Arquivo acima de 16 MB" };
  const kind = attachmentKind(mime);
  return { ok: true, media: { path, kind, mime, file_name: safeFileName(typeof a.name === "string" ? a.name : null, mime) }, size };
}

/** Lê o anexo guardado na fila (payload_json.media); null quando o item é só texto ou veio torto. */
export function queuedMediaOf(raw: unknown): QueuedMedia | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const kinds: AttachmentKind[] = ["image", "video", "audio", "document"];
  if (typeof m.path !== "string" || typeof m.mime !== "string" || typeof m.file_name !== "string") return null;
  if (!kinds.includes(m.kind as AttachmentKind)) return null;
  return { path: m.path, kind: m.kind as AttachmentKind, mime: m.mime, file_name: m.file_name };
}

/** Corpo do POST /message/sendMedia da Evolution (áudio do WhatsApp não tem legenda). */
export function evolutionMediaBody(number: string, media: QueuedMedia, url: string, caption: string): Record<string, unknown> {
  const text = caption.trim();
  return {
    number,
    mediatype: media.kind,
    media: url,
    fileName: evolutionFileName(media.kind, media.mime, media.file_name),
    ...(text && media.kind !== "audio" ? { caption: text } : {}),
  };
}

/** Corpo da Cloud API da Meta (mídia por link). */
export function metaMediaBody(to: string, media: QueuedMedia, url: string, caption: string): Record<string, unknown> {
  const text = caption.trim();
  const part: Record<string, unknown> = { link: url };
  if (text && media.kind !== "audio") part.caption = text;
  if (media.kind === "document") part.filename = media.file_name;
  return { messaging_product: "whatsapp", to, type: media.kind, [media.kind]: part };
}
