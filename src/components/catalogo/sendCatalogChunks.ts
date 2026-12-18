import { supabase } from "@/integrations/supabase/client";
import { MAX_CATALOG_PHOTOS, type CatalogProduct } from "./catalogoHelpers";

type Body = Record<string, unknown>;
export type Item = { id: string; name?: string; image_urls?: string[] };
type Outcome = { id: string; status: "sent" | "failed" | "skipped"; reason?: string; retryable?: boolean; recorded?: boolean; extras_failed?: number };

/** Erro que não adianta repetir (número desconectado, cliente sem WhatsApp, sem saldo...): o envio para na hora. */
export interface CatalogSendFatal {
  code: string;
  message: string;
  /** com code CHOOSE_WHATSAPP_NUMBER: os números conectados para a tela perguntar por qual enviar */
  numbers?: { id: string; name: string }[];
}

export interface CatalogSendResult<T extends Item = Item> {
  sent: number;
  /** produtos que continuam sem enviar (falhou depois de todas as tentativas ou o envio foi interrompido) */
  failed: number;
  images_sent: number;
  token_cost: number;
  /** fotos extras (modo "separadas") que não saíram, de produtos que saíram: só informativo, não reenvia sozinho */
  extras_failed: number;
  pending: T[];
  stopped: boolean;
  /** por que parou (texto para a tela); null = terminou normalmente */
  error: string | null;
  fatal: CatalogSendFatal | null;
  /** ids dos produtos que o servidor gravou no histórico da conversa (não precisam de nota interna) */
  recorded: string[];
}

export interface SendCatalogControl {
  /** consultado entre uma chamada e outra: a chamada em andamento sempre termina (não dá para desfazer um envio no meio) */
  shouldStop?: () => boolean;
  onProgress?: (sent: number, total: number) => void;
}

const ATTEMPTS = 3;
const RETRY_WAIT_MS = [0, 3000, 8000];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SIZE_KEY = /tamanho|^tam\.?$|size|numera/i;
const SIZE_ORDER = ["RN", "PP", "P", "M", "G", "GG", "XG", "EXG", "XGG", "EG", "EGG", "G1", "G2", "G3", "G4", "G5", "X1", "X2", "X3", "X4", "U", "UN", "UNICO", "ÚNICO"];
const SIZE_VALUE = /^(\d{1,2}(\/\d{1,2})?|[A-Z]{1,3}\d?|ÚNICO|UNICO)$/;

function sizeRank(s: string): [number, number] {
  const i = SIZE_ORDER.indexOf(s.toUpperCase());
  if (i >= 0) return [0, i];
  const n = Number.parseFloat(s.replace(",", "."));
  return Number.isFinite(n) ? [1, n] : [2, 0];
}

/**
 * Tamanhos com estoque do produto (para a legenda), em ordem de grade: PP, P, M, G, GG, EXG, G1... e números crescentes.
 * Usa o atributo "Tamanho" das variações; sem ele (grade da LI com nome trocado, ex. "Costa Del Sol": EXG, G, GG...),
 * aproveita os valores que têm cara de tamanho.
 */
export function catalogSizes(p: Pick<CatalogProduct, "variants">): string[] {
  const named = new Set<string>(), guessed = new Set<string>();
  for (const v of p.variants ?? []) {
    if (!(v.stock > 0)) continue;
    for (const [k, raw] of Object.entries(v.attrs ?? {})) {
      const val = String(raw ?? "").trim();
      if (!val) continue;
      if (SIZE_KEY.test(k)) named.add(val);
      else if (SIZE_VALUE.test(val.toUpperCase())) guessed.add(val);
    }
  }
  const list = [...(named.size ? named : guessed)];
  return list.sort((a, b) => {
    const [ga, va] = sizeRank(a), [gb, vb] = sizeRank(b);
    return ga - gb || va - vb || a.localeCompare(b, "pt-BR");
  });
}

/** Produto do catálogo no formato que a função whatsapp-send-catalog recebe. */
export function toCatalogPayload(p: CatalogProduct) {
  return {
    id: p.id, name: p.name, price: p.price, stock: p.stock,
    image_url: p.imageUrl, image_urls: (p.sendImages?.length ? p.sendImages : p.images.slice(0, 1)).slice(0, MAX_CATALOG_PHOTOS),
    variations: p.variations, sizes: catalogSizes(p), sku: p.sku, source: p.source,
  };
}

/**
 * A colagem é montada no servidor e gasta CPU; a função aguenta ~1 colagem por chamada antes do limite do runtime (erro 546).
 * Então cada produto com colagem vai numa chamada própria e os de foto única são agrupados.
 */
export function chunkCatalogProducts<T extends Item>(products: T[], collage: boolean): T[][] {
  const chunks: T[][] = [];
  let cur: T[] = [], weight = 0;
  for (const p of products) {
    const w = collage && (p.image_urls?.length ?? 0) > 1 ? 2 : 0.5;
    if (cur.length && weight + w > 2) { chunks.push(cur); cur = []; weight = 0; }
    cur.push(p); weight += w;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}

type Reply = {
  sent?: number; images_sent?: number; token_cost?: number; failed?: number; skipped?: number;
  results?: Outcome[]; fatal?: CatalogSendFatal; resolved_phone?: string;
};

/**
 * Resposta de erro da função: 4xx é sempre definitivo (número desconectado, sem saldo, cliente sem WhatsApp...) e vem com
 * `{ error, code }` em português; 503 = a função nem começou (reinício), pode repetir; 5xx/546/rede = a chamada pode ter
 * caído DEPOIS de mandar um produto (`uncertain`): não repete sozinho, senão o cliente recebe o mesmo produto de novo.
 */
async function readInvokeError(error: unknown): Promise<{ fatal: CatalogSendFatal | null; message: string; uncertain: boolean }> {
  const ctx = (error as { context?: unknown } | null)?.context;
  if (ctx instanceof Response) {
    const body = await ctx.clone().json().catch((): null => null) as { error?: string; code?: string; numbers?: CatalogSendFatal["numbers"] } | null;
    if (ctx.status === 401) return { fatal: { code: "UNAUTHORIZED", message: "Sua sessão expirou. Entre de novo e reenvie." }, message: "", uncertain: false };
    if (ctx.status >= 400 && ctx.status < 500) {
      return { fatal: { code: body?.code ?? `HTTP_${ctx.status}`, message: body?.error ?? "O servidor recusou o envio.", numbers: body?.numbers }, message: "", uncertain: false };
    }
    if (ctx.status === 503) return { fatal: null, message: "O servidor estava reiniciando. Use Reenviar.", uncertain: false };
    return { fatal: null, message: `O servidor parou no meio do envio (erro ${ctx.status}).`, uncertain: true };
  }
  return { fatal: null, message: "A conexão com o servidor caiu no meio do envio.", uncertain: true };
}

const UNCERTAIN_HINT = " Alguns produtos podem ter saído: confira a conversa antes de usar Reenviar.";

/**
 * Envia o catálogo em chamadas sequenciais. O que falhou por motivo passageiro é reenviado sozinho (até 3 rodadas);
 * o que não adianta repetir (foto indisponível, envio incerto, chamada que caiu no meio) fica pendente para o botão "Reenviar"; erro definitivo
 * (número desconectado, cliente sem WhatsApp, sem saldo) para tudo na hora. Produto enviado nunca é reenviado.
 */
export async function sendCatalogInChunks<T extends Item>(
  base: Body, products: T[], collage: boolean, control: SendCatalogControl = {},
): Promise<CatalogSendResult<T>> {
  const total = { sent: 0, images_sent: 0, token_cost: 0, extras_failed: 0 };
  const sentIds = new Set<string>(), heldIds = new Set<string>(), recorded: string[] = [];
  let body = base;
  let lastError: string | null = null;
  let uncertainError: string | null = null;
  let fatal: CatalogSendFatal | null = null;
  let stopped = false;
  const queue = () => products.filter((p) => !sentIds.has(String(p.id)) && !heldIds.has(String(p.id)));

  for (let attempt = 0; attempt < ATTEMPTS && queue().length && !stopped && !fatal; attempt++) {
    if (RETRY_WAIT_MS[attempt]) await wait(RETRY_WAIT_MS[attempt]);
    lastError = null;
    for (const chunk of chunkCatalogProducts(queue(), collage)) {
      if (control.shouldStop?.()) { stopped = true; break; }
      const { data, error } = await supabase.functions.invoke("whatsapp-send-catalog", { body: { ...body, products: chunk } });
      if (error || !data) {
        const e = await readInvokeError(error);
        if (e.fatal) { fatal = e.fatal; break; }
        if (e.uncertain) {
          // não reenvia sozinho: o produto pode ter saído antes da queda (o servidor já cobrou o que saiu)
          for (const p of chunk) heldIds.add(String(p.id));
          uncertainError = e.message + UNCERTAIN_HINT;
        } else lastError = e.message;
        continue;
      }
      const r = data as Reply;
      total.sent += r.sent ?? 0; total.images_sent += r.images_sent ?? 0; total.token_cost += r.token_cost ?? 0;
      if (r.results) {
        for (const o of r.results) {
          const id = String(o.id);
          if (o.status === "sent") { sentIds.add(id); if (o.recorded) recorded.push(id); total.extras_failed += o.extras_failed ?? 0; }
          // skipped repetível (time_budget, collage_limit: o servidor só monta 1 colagem por chamada) NÃO fica retido: volta
          // para a fila e vai na próxima rodada de chamadas (cada chamada seguinte recebe só 1 produto com colagem)
          else if (o.retryable === false) heldIds.add(id);
        }
      } else if (!r.failed && !r.skipped) for (const p of chunk) sentIds.add(String(p.id)); // servidor antigo, sem resultado por produto
      if (r.resolved_phone) body = { ...body, phone: r.resolved_phone }; // o celular certo era o outro (com/sem o nono dígito)
      control.onProgress?.(total.sent, products.length);
      if (r.fatal) { fatal = r.fatal; break; }
    }
    if (control.shouldStop?.()) stopped = true;
  }
  const pending = products.filter((p) => !sentIds.has(String(p.id)));
  const error = fatal?.message ?? uncertainError ?? (pending.length && !stopped ? lastError : null);
  return { ...total, failed: pending.length, pending, stopped, error, fatal, recorded };
}
