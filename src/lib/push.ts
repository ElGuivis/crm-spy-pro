// Notificações no celular/navegador (Web Push): service worker (/sw.js) e inscrição do aparelho.
// iPhone: só funciona com o SpyPro aberto pelo ícone da Tela de Início (iOS 16.4+), e a inscrição tem de nascer de um
// toque do usuário. Por isso o service worker é registrado ANTES (ao abrir a tela) e o toque só chama `subscribe`.
// O servidor envia pela edge function push-dispatch (fila push_outbox, migration 20261130000001).

/** Chave pública VAPID. A privada fica só no servidor (/opt/supabase/functions.env); trocar o par = todos ativam de novo. */
export const VAPID_PUBLIC_KEY = "BHbwEoDXt-A3eTlKqEX0FQt_x-uNNa7JO6s7KxCWhz539-4mGD1y1OplACjKG2u0xeyJ8N13u0scklNwwmvpPw4";

export type PushSupport = "supported" | "needs-install" | "unsupported";

export interface PushKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export function isIos(): boolean {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function isStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  return window.matchMedia?.("(display-mode: standalone)").matches === true || nav.standalone === true;
}

export function pushSupport(): PushSupport {
  if (typeof window === "undefined" || typeof navigator === "undefined") return "unsupported";
  const capable = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (capable && (!isIos() || isStandalone())) return "supported";
  // iPhone numa aba do Safari não tem PushManager: precisa abrir pelo ícone da Tela de Início
  if (isIos() && !isStandalone()) return "needs-install";
  return "unsupported";
}

export function notificationPermission(): NotificationPermission | "unsupported" {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
}

function serverKeyBytes(): Uint8Array<ArrayBuffer> {
  const b64 = VAPID_PUBLIC_KEY.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function usesCurrentServerKey(sub: PushSubscription): boolean {
  const key = sub.options?.applicationServerKey;
  if (!key) return true; // navegador não informa: assume a chave atual
  const a = new Uint8Array(key);
  const b = serverKeyBytes();
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function subscriptionKeys(sub: PushSubscription): PushKeys {
  const json = sub.toJSON();
  return { endpoint: sub.endpoint, p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" };
}

/** Registra o service worker e devolve o registro já ativo. Inscrição feita com outra chave VAPID é descartada. */
export async function prepareServiceWorker(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  const registration = await navigator.serviceWorker.ready;
  const existing = await registration.pushManager.getSubscription();
  if (existing && !usesCurrentServerKey(existing)) await existing.unsubscribe();
  return registration;
}

/**
 * Inscreve este aparelho. Na ativação, CHAMAR DIRETO NO TOQUE (sem `await` antes): no iPhone o pedido de permissão só
 * aparece se nascer do gesto do usuário. Se já houver inscrição com a chave atual, o navegador devolve a mesma.
 */
export function subscribeDevice(registration: ServiceWorkerRegistration): Promise<PushSubscription> {
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: serverKeyBytes() });
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return registration ? registration.pushManager.getSubscription() : null;
}

// Marca local de "esta conta ativou neste aparelho": o app só renova a inscrição de quem ativou (outra conta que
// entrar no mesmo celular não passa a receber sem pedir).
const MARK_PREFIX = "spypro.push.endpoint.";

export function rememberedEndpoint(userId: string): string | null {
  try {
    return localStorage.getItem(MARK_PREFIX + userId);
  } catch {
    return null;
  }
}

export function rememberEndpoint(userId: string, endpoint: string | null): void {
  try {
    if (endpoint) localStorage.setItem(MARK_PREFIX + userId, endpoint);
    else localStorage.removeItem(MARK_PREFIX + userId);
  } catch {
    /* navegação privada: só perde a renovação automática */
  }
}

/** Mensagem do erro de inscrição em português (permissão negada é o caso comum). */
export function subscribeErrorMessage(err: unknown): string {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError" || notificationPermission() === "denied") {
    return "Permissão negada. Libere as notificações do SpyPro nos ajustes do aparelho e tente de novo.";
  }
  if (name === "AbortError") return "O serviço de notificações do aparelho não respondeu. Tente de novo em instantes.";
  return err instanceof Error && err.message ? err.message : "Não foi possível ativar as notificações.";
}
