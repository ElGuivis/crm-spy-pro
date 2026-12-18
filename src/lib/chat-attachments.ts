/**
 * Anexo do chat de atendimento (foto, vídeo, áudio, documento). O tipo segue a MESMA regra da função
 * (supabase/functions/_shared/chat-attachment.ts; teste scripts/chat-attachment-sync.test.ts).
 * Sem import de '@/...': o teste de sincronia roda este arquivo no Deno.
 */

export type AttachmentKind = 'image' | 'video' | 'audio' | 'document';

/** Limite do bucket chat-media e do WhatsApp para foto/vídeo. */
export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;

const IMAGE = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const VIDEO = new Set(['video/mp4', 'video/3gpp', 'video/quicktime']);
const AUDIO = new Set(['audio/mpeg', 'audio/mp3', 'audio/ogg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/x-aac', 'audio/amr', 'audio/opus']);

/** Tipo do arquivo pelo navegador; sem tipo (alguns Android), pela extensão do nome. */
export function fileMime(file: { type: string; name: string }): string {
  if (file.type) return file.type.toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const byExt: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
    heic: 'image/heic', heif: 'image/heif',
    mp4: 'video/mp4', mov: 'video/quicktime', '3gp': 'video/3gpp', webm: 'video/webm',
    mp3: 'audio/mpeg', ogg: 'audio/ogg', opus: 'audio/opus', m4a: 'audio/mp4', aac: 'audio/aac', amr: 'audio/amr', wav: 'audio/wav',
    pdf: 'application/pdf', txt: 'text/plain', csv: 'text/csv', zip: 'application/zip',
    doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  };
  return byExt[ext] ?? 'application/octet-stream';
}

export function attachmentKind(mime: string): AttachmentKind {
  const m = mime.toLowerCase();
  if (IMAGE.has(m)) return 'image';
  if (VIDEO.has(m)) return 'video';
  if (AUDIO.has(m)) return 'audio';
  return 'document';
}

/**
 * Número da API oficial da Meta: foto só JPEG/PNG, vídeo só MP4/3GP, áudio AAC/MP4/MPEG/AMR/OGG; o resto vai como
 * documento (a função faz a mesma troca em kindForProvider). Usado para avisar antes de enviar.
 */
export function sentAsDocumentByMeta(mime: string): boolean {
  const m = mime.toLowerCase();
  const kind = attachmentKind(m);
  if (kind === 'image') return !['image/jpeg', 'image/png'].includes(m);
  if (kind === 'video') return !['video/mp4', 'video/3gpp'].includes(m);
  if (kind === 'audio') return !['audio/aac', 'audio/x-aac', 'audio/mp4', 'audio/mpeg', 'audio/mp3', 'audio/amr', 'audio/ogg', 'audio/opus'].includes(m);
  return false;
}

export const KIND_LABEL: Record<AttachmentKind, string> = {
  image: 'Foto', video: 'Vídeo', audio: 'Áudio', document: 'Documento',
};

/** "2,4 MB" / "830 KB". */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;
  return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString('pt-BR')} KB`;
}

/** Extensão do arquivo guardado no bucket (só letras e números; o nome real vai à parte). */
export function storageExt(file: { type: string; name: string }): string {
  const dot = file.name.lastIndexOf('.');
  const fromName = dot > 0 ? file.name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) : '';
  if (fromName) return fromName;
  return fileMime(file).split('/')[1]?.replace(/[^a-z0-9]/g, '').slice(0, 5) || 'bin';
}

/** Acima disso a foto é reduzida no aparelho antes de subir (foto de celular tem 3–8 MB; o WhatsApp reduz de todo jeito). */
const SHRINK_FROM_BYTES = 1.5 * 1024 * 1024;
const MAX_SIDE = 2048;

/**
 * Reduz foto grande (JPEG/PNG/WebP) para no máximo 2048 px, JPEG 85%: sobe mais rápido no 4G.
 * GIF e foto pequena ficam como estão; se o navegador não conseguir, manda a original.
 */
export async function shrinkImage(file: File): Promise<File> {
  const mime = fileMime(file);
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mime) || file.size < SHRINK_FROM_BYTES) return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); // foto em pé continua em pé
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
    if (!blob || blob.size >= file.size) return file;
    const name = file.name.replace(/\.[^.]+$/, '') + '.jpg';
    return new File([blob], name, { type: 'image/jpeg', lastModified: file.lastModified });
  } catch {
    return file;
  }
}
