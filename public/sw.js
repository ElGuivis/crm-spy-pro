// Service worker do SpyPro: SÓ notificações no celular/navegador (Web Push). Não guarda páginas em cache:
// o app continua vindo da rede a cada abertura (deploy novo vale na hora).
// O texto chega cifrado do servidor (edge function push-dispatch) como JSON: { title, body, url, tag, ts }.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data ? event.data.text() : "" };
  }
  // o iPhone exige que TODO push mostre uma notificação (senão a inscrição pode ser cancelada)
  const options = {
    body: data.body || "",
    icon: "/icon-192.png",
    // Android: ícone pequeno da barra de status (silhueta branca; o sistema só usa a transparência)
    badge: "/badge-96.png",
    tag: data.tag || undefined,
    renotify: Boolean(data.tag),
    timestamp: typeof data.ts === "number" ? data.ts : Date.now(),
    data: { url: typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/dashboard" },
  };
  event.waitUntil(self.registration.showNotification(data.title || "SpyPro", options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url || "/dashboard", self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
    if (!open) {
      await self.clients.openWindow(target);
      return;
    }
    await open.focus();
    if (open.url === target) return;
    try {
      await open.navigate(target);
    } catch {
      // navegador sem navigate() no service worker: o app troca de página sozinho (usePushKeepAlive)
      open.postMessage({ type: "spypro:navigate", url: target });
    }
  })());
});
