import { supabase } from '@/integrations/supabase/client';

export class UploadCancelled extends Error {
  constructor() { super('Envio cancelado'); this.name = 'UploadCancelled'; }
}

interface UploadArgs {
  bucket: string;
  path: string;
  file: Blob;
  contentType: string;
  signal: AbortSignal;
  onProgress: (percent: number) => void;
}

/**
 * Sobe o arquivo no Storage com progresso e cancelamento (o supabase-js não tem nenhum dos dois). Mesmo pedido que
 * ele faz (POST multipart em /storage/v1/object, sem sobrescrever). Cancelar aborta a conexão: o Storage só cria o
 * arquivo quando recebe o corpo inteiro, então não sobra arquivo parcial.
 * Devolve a mensagem de erro do Storage (ou null quando subiu); cancelamento lança UploadCancelled.
 */
export async function uploadWithProgress({ bucket, path, file, contentType, signal, onProgress }: UploadArgs): Promise<string | null> {
  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  if (!token) return 'Sessão expirada. Entre de novo.';
  if (signal.aborted) throw new UploadCancelled();

  const base = String(import.meta.env.VITE_SUPABASE_URL).replace(/\/$/, '');
  const url = `${base}/storage/v1/object/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`;
  const form = new FormData();
  form.append('cacheControl', '3600');
  form.append('', new Blob([file], { type: contentType }));

  return new Promise<string | null>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();
    signal.addEventListener('abort', onAbort, { once: true });
    const done = () => signal.removeEventListener('abort', onAbort);
    xhr.open('POST', url);
    xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.setRequestHeader('apikey', String(import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY));
    xhr.setRequestHeader('x-upsert', 'false');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100))); };
    xhr.onload = () => {
      done();
      if (xhr.status >= 200 && xhr.status < 300) { onProgress(100); resolve(null); return; }
      let msg = `erro ${xhr.status}`;
      try { const b = JSON.parse(xhr.responseText); msg = b.message || b.error || msg; } catch { /* corpo não é JSON */ }
      resolve(msg);
    };
    xhr.onerror = () => { done(); resolve('sem conexão com o servidor'); };
    xhr.ontimeout = () => { done(); resolve('tempo esgotado'); };
    xhr.onabort = () => { done(); reject(new UploadCancelled()); };
    xhr.send(form);
  });
}
