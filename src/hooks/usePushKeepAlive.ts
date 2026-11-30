import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import {
  notificationPermission,
  prepareServiceWorker,
  pushSupport,
  rememberEndpoint,
  rememberedEndpoint,
  subscribeDevice,
  subscriptionKeys,
} from "@/lib/push";

/**
 * Notificações no celular, com o app aberto (montado uma vez no MainLayout):
 * 1. troca de página quando a notificação é tocada e o navegador não deixa o service worker navegar (fallback do sw.js);
 * 2. para a conta que ATIVOU neste aparelho, renova a inscrição ao abrir o app: refaz se o navegador perdeu ou se o
 *    servidor apagou (o serviço de push respondeu 410), e troca o endereço guardado se ele mudou.
 */
export function usePushKeepAlive() {
  const { user } = useAuth();
  const userId = user?.id ?? null;

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (typeof data !== "object" || data === null) return;
      const { type, url } = data as { type?: unknown; url?: unknown };
      if (type !== "spypro:navigate" || typeof url !== "string") return;
      const target = new URL(url, window.location.origin);
      // recarrega a página (e não só a rota): a tela de Atendimentos lê ?c= ao abrir
      if (target.origin === window.location.origin) window.location.assign(target.pathname + target.search);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    navigator.serviceWorker.startMessages?.();
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    if (!userId || pushSupport() !== "supported" || notificationPermission() !== "granted") return;
    const previous = rememberedEndpoint(userId);
    if (!previous) return; // esta conta não ativou neste aparelho: não passa a receber sem pedir
    let alive = true;
    (async () => {
      const registration = await prepareServiceWorker();
      let sub = await registration.pushManager.getSubscription();
      const { data } = await supabase.rpc("get_push_status", { _endpoint: sub?.endpoint ?? null });
      const known = typeof data === "object" && data !== null && !!(data as { this_device?: unknown }).this_device;
      if (!sub || !known) {
        if (sub) await sub.unsubscribe().catch(() => false);
        // sem toque o iPhone pode recusar: aí a pessoa ativa de novo em Configurações → Notificações
        sub = await subscribeDevice(registration);
      }
      if (!alive) return;
      const keys = subscriptionKeys(sub);
      const { error } = await supabase.rpc("save_push_subscription", {
        _endpoint: keys.endpoint,
        _p256dh: keys.p256dh,
        _auth: keys.auth,
        _user_agent: navigator.userAgent.slice(0, 300),
      });
      if (error) return;
      if (keys.endpoint !== previous) {
        await supabase.rpc("remove_push_subscription", { _endpoint: previous });
        rememberEndpoint(userId, keys.endpoint);
      }
    })().catch(() => {
      /* notificação no celular é complemento: falha aqui não atrapalha o app */
    });
    return () => {
      alive = false;
    };
  }, [userId]);
}
