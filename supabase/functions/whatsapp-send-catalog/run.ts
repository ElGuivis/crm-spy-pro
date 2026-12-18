import { brPhoneVariants } from "../_shared/br-phone.ts";
import { buildCaption, type CaptionOptions } from "./caption.ts";
import type { FailureKind, SendOutcome } from "./evolution.ts";
import { EXTRA_PHOTO_GAP_MS } from "./pace.ts";

/**
 * Laço de envio dos produtos de UMA chamada, separado do handler para ser testado com dependências falsas
 * (tests/whatsapp-send-catalog.test.ts). Regras:
 *  - 1 token por produto que saiu (a 1ª foto/colagem), cobrado LOGO DEPOIS do envio (a chamada pode cair no meio: o que
 *    saiu já está pago); fotos extras não cobram; saldo acabou no meio = PARA (fatal INSUFFICIENT_TOKENS);
 *  - número sem WhatsApp: tenta 1 vez o mesmo celular com/sem o nono dígito; se não existir, PARA (fatal);
 *  - número da loja caído ou sem resposta: PARA (fatal) — o navegador não repete as rodadas em vão;
 *  - foto que a Evolution não consegue baixar: tenta a próxima foto do produto; sem nenhuma, falha sem repetir;
 *  - tempo da chamada esgotado: o resto volta como `skipped` (o navegador manda na próxima chamada);
 *  - no máximo `maxCollages` (1) colagens por chamada: montar colagem gasta CPU (~3 s de limite por chamada); os demais
 *    produtos com colagem voltam como `skipped` `collage_limit` repetível (o navegador manda na próxima chamada);
 *  - foto extra (modo "separadas") que não sai é contada em `extras_failed` do produto (não reenvia sozinho).
 */
export interface RunProduct {
  id: string;
  name?: unknown;
  price?: unknown;
  sizes?: unknown;
  sku?: unknown;
  source?: unknown;
  /** fotos já filtradas (pickCatalogImages), na ordem de envio */
  images: string[];
}

export type Layout = "collage" | "separate" | "single";

export interface ProductResult {
  id: string;
  status: "sent" | "failed" | "skipped";
  /** motivo de falha/pulo: no_photo, photo_unavailable, uncertain, refused, time_budget, collage_limit ou o código do erro fatal */
  reason?: string;
  /** false = o navegador não reenvia sozinho (fica para o botão "Reenviar") */
  retryable?: boolean;
  /** true = gravado no histórico da conversa */
  recorded?: boolean;
  /** fotos extras do produto (modo "separadas") que não saíram; o produto em si saiu */
  extras_failed?: number;
}

export interface Fatal { code: string; message: string }

export interface RunInput {
  products: RunProduct[];
  number: string;
  isLid: boolean;
  useCollage: boolean;
  caption: CaptionOptions;
  /** a partir deste instante (ms) não começa produto novo */
  productDeadline: number;
  /** a partir deste instante não manda foto extra */
  extrasDeadline: number;
  /** colagens montadas por chamada (padrão 1): protege o limite de CPU do runtime */
  maxCollages?: number;
}

export interface RunDeps {
  send(number: string, media: string, caption: string | undefined, isBase64: boolean): Promise<SendOutcome>;
  buildCollage(urls: string[]): Promise<string>;
  waitTurn(deadline: number): Promise<void>;
  afterSend(): Promise<void>;
  /** cobra 1 token do produto que acabou de sair: true = cobrado, false = sem saldo (para tudo), null = erro (só registra) */
  charge?(p: RunProduct): Promise<boolean | null>;
  onProductSent(p: RunProduct, info: { caption: string; messageId: string | null; layout: Layout; mainPhoto: string }): Promise<boolean>;
  /** foto extra do mesmo produto (modo "separadas") que saiu: vai para o histórico da conversa */
  onExtraSent?(p: RunProduct, photo: string, messageId: string | null): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(msg: string): void;
}

export interface RunOutput {
  results: ProductResult[];
  sent: number;
  failed: number;
  skipped: number;
  imagesSent: number;
  collages: number;
  /** produtos cobrados (1 token cada) */
  charged: number;
  fatal: Fatal | null;
  /** o celular que funcionou, quando foi a outra forma (com/sem o nono dígito) */
  resolvedNumber: string | null;
}

const FATAL_MESSAGES: Record<string, (n: string) => string> = {
  recipient_missing: (n) => `O número ${n.replace(/@lid$/, "")} não tem WhatsApp. Confira o número e envie de novo. Nenhum token foi gasto com ele.`,
  instance_down: () => "O número da loja desconectou do WhatsApp durante o envio. Reconecte pelo QR Code em Integrações e use \"Reenviar\": o que não saiu não foi cobrado.",
  uncertain: () => "O WhatsApp da loja não respondeu a tempo: o último produto pode ter saído. Confira a conversa antes de reenviar.",
};
const FATAL_CODES: Partial<Record<FailureKind, string>> = {
  recipient_missing: "RECIPIENT_NOT_ON_WHATSAPP", instance_down: "WHATSAPP_DISCONNECTED", uncertain: "WHATSAPP_NOT_RESPONDING",
};

export async function runCatalogSend(input: RunInput, deps: RunDeps): Promise<RunOutput> {
  const out: RunOutput = { results: [], sent: 0, failed: 0, skipped: 0, imagesSent: 0, collages: 0, charged: 0, fatal: null, resolvedNumber: null };
  let number = input.number;
  let variantTried = input.isLid;
  const maxCollages = input.maxCollages ?? 1;
  let collageBuilds = 0; // tentativas (a que falha também gastou CPU)
  // lido por função: o TypeScript não vê que `send` (closure) muda out.fatal no meio do laço
  const fatalNow = (): Fatal | null => out.fatal;

  const setFatal = (kind: FailureKind) => {
    out.fatal = { code: FATAL_CODES[kind] ?? "SEND_FAILED", message: (FATAL_MESSAGES[kind] ?? (() => "Falha no envio."))(number) };
  };

  /** Envia; com "sem WhatsApp" tenta uma vez a outra forma do celular. Falha fatal fica em out.fatal. */
  const send = async (media: string, caption: string | undefined, isBase64: boolean): Promise<SendOutcome> => {
    let r = await deps.send(number, media, caption, isBase64);
    if (!r.ok && r.kind === "recipient_missing" && !variantTried) {
      variantTried = true;
      const alt = brPhoneVariants(number).find((v) => v !== number);
      if (alt) {
        const r2 = await deps.send(alt, media, caption, isBase64);
        if (r2.ok || r2.kind !== "recipient_missing") { number = alt; out.resolvedNumber = alt; }
        r = r2;
      }
    }
    if (!r.ok && FATAL_CODES[r.kind]) setFatal(r.kind);
    return r;
  };

  const finish = (p: RunProduct, status: ProductResult["status"], extra: Omit<ProductResult, "id" | "status"> = {}) => {
    out.results.push({ id: p.id, status, ...extra });
    if (status === "sent") out.sent++; else if (status === "failed") out.failed++; else out.skipped++;
  };

  for (const p of input.products) {
    const stop = fatalNow();
    if (stop) { finish(p, "skipped", { reason: stop.code, retryable: false }); continue; }
    if (deps.now() >= input.productDeadline) { finish(p, "skipped", { reason: "time_budget", retryable: true }); continue; }
    if (!p.images.length) { finish(p, "failed", { reason: "no_photo", retryable: false }); continue; }
    const wantsCollage = input.useCollage && p.images.length > 1;
    if (wantsCollage && collageBuilds >= maxCollages) { finish(p, "skipped", { reason: "collage_limit", retryable: true }); continue; }

    const text = buildCaption(p, input.caption);
    const caption = text || undefined; // tudo desligado na legenda: vai só a foto
    let layout: Layout | null = null;
    let primary: { url: string; messageId: string | null } | null = null;
    let lastKind: FailureKind | null = null;
    // a colagem é montada ANTES de esperar a vez: o tempo de montar conta no intervalo entre fotos
    let collage: string | null = null;
    if (wantsCollage) {
      collageBuilds++;
      try { collage = await deps.buildCollage(p.images); } catch (e) { deps.log(`colagem falhou (${p.id}), vai separada: ${(e as Error).message}`); }
    }
    await deps.waitTurn(input.productDeadline);

    if (collage) {
      const r = await send(collage, caption, true);
      if (r.ok) { layout = "collage"; primary = { url: p.images[0], messageId: r.messageId }; out.collages++; out.imagesSent += p.images.length; }
      else lastKind = r.kind;
    }

    // Foto a foto (sem colagem, ou a colagem falhou sem ser erro fatal): a 1ª que a Evolution conseguir baixar leva a legenda.
    let rest: string[] = [];
    if (!primary && !fatalNow()) {
      for (let i = 0; i < p.images.length; i++) {
        const r = await send(p.images[i], caption, false);
        if (r.ok) { primary = { url: p.images[i], messageId: r.messageId }; rest = p.images.slice(i + 1); out.imagesSent++; break; }
        lastKind = r.kind;
        if (r.kind !== "media_unavailable") break;
      }
      layout = p.images.length > 1 ? "separate" : "single";
    }

    if (!primary) {
      const fatal = fatalNow();
      const reason = fatal?.code ?? (lastKind === "media_unavailable" ? "photo_unavailable" : lastKind ?? "refused");
      finish(p, "failed", { reason, retryable: !fatal && lastKind === "refused" });
      continue;
    }

    await deps.afterSend();
    const charged = deps.charge ? await deps.charge(p) : null;
    if (charged) out.charged++;
    else if (charged === false) {
      out.fatal = { code: "INSUFFICIENT_TOKENS", message: "O saldo de tokens acabou durante o envio. Recarregue e use \"Reenviar\" para o que faltou." };
    }
    const recorded = await deps.onProductSent(p, { caption: text, messageId: primary.messageId, layout: layout ?? "single", mainPhoto: primary.url });
    finish(p, "sent", { recorded });

    let extrasSent = 0;
    for (const extra of rest) {
      if (fatalNow() || deps.now() >= input.extrasDeadline) break;
      await deps.sleep(EXTRA_PHOTO_GAP_MS);
      const r = await send(extra, undefined, false);
      if (r.ok) { out.imagesSent++; extrasSent++; await deps.afterSend(); await deps.onExtraSent?.(p, extra, r.messageId); }
      else deps.log(`foto extra não saiu (${p.id}): ${r.kind}`);
    }
    const extrasFailed = rest.length - extrasSent; // inclui as que ficaram sem mandar (tempo ou erro fatal)
    if (extrasFailed > 0) {
      out.results[out.results.length - 1].extras_failed = extrasFailed;
      deps.log(`${extrasFailed} foto(s) extra(s) de ${p.id} não saíram`);
    }
  }
  return out;
}
