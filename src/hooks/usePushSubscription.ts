import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import {
  currentSubscription,
  notificationPermission,
  prepareServiceWorker,
  pushSupport,
  rememberEndpoint,
  subscribeDevice,
  subscribeErrorMessage,
  subscriptionKeys,
  type PushSupport,
} from "@/lib/push";

export interface PushDeviceStatus {
  active: boolean;
  notifySales: boolean;
  notifyAttendance: boolean;
  devices: number;
  lastError: string | null;
  lastSuccessAt: string | null;
}

export type PushTestOutcome =
  | { kind: "delivered"; devices: number }
  | { kind: "no-device" }
  | { kind: "failed"; detail: string }
  | { kind: "queued" };

export interface PushPrefs {
  sales?: boolean;
  attendance?: boolean;
}

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function parseStatus(data: unknown, endpoint: string | null): PushDeviceStatus {
  const root = isRec(data) ? data : {};
  const device = isRec(root.this_device) ? root.this_device : null;
  return {
    active: endpoint !== null && device !== null,
    notifySales: device ? device.notify_sales !== false : true,
    notifyAttendance: device ? device.notify_attendance !== false : true,
    devices: typeof root.devices === "number" ? root.devices : 0,
    lastError: device && typeof device.last_error === "string" ? device.last_error : null,
    lastSuccessAt: device && typeof device.last_success_at === "string" ? device.last_success_at : null,
  };
}

function parseTestOutcome(data: unknown): PushTestOutcome | null {
  if (!isRec(data) || data.sent !== true) return null;
  const result = isRec(data.result) ? data.result : {};
  const ok = typeof result.ok === "number" ? result.ok : 0;
  if (ok > 0) return { kind: "delivered", devices: ok };
  if (result.targets === 0) return { kind: "no-device" };
  const first = Array.isArray(result.failed) && isRec(result.failed[0]) ? result.failed[0] : {};
  const detail = [first.status, first.detail].filter((v) => v !== null && v !== undefined && v !== "").join(" ");
  return { kind: "failed", detail: detail || "o serviço de notificações recusou" };
}

/** Estado e ações das notificações no celular deste aparelho (Configurações → Notificações). */
export function usePushSubscription() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const queryClient = useQueryClient();
  const [support] = useState<PushSupport>(pushSupport);
  const [permission, setPermission] = useState(notificationPermission);
  const registration = useRef<ServiceWorkerRegistration | null>(null);
  const [ready, setReady] = useState(false);

  // registra o service worker ao abrir a tela: o toque em "Ativar" chama subscribe sem esperar nada antes
  useEffect(() => {
    if (support !== "supported") return;
    let alive = true;
    prepareServiceWorker()
      .then((reg) => {
        if (!alive) return;
        registration.current = reg;
        setReady(true);
      })
      .catch(() => {
        /* sem service worker: o botão fica desabilitado */
      });
    return () => {
      alive = false;
    };
  }, [support]);

  const status = useQuery({
    queryKey: ["push-status", userId],
    enabled: !!userId && support === "supported",
    queryFn: async () => {
      const sub = await currentSubscription();
      const { data, error } = await supabase.rpc("get_push_status", { _endpoint: sub?.endpoint ?? null });
      if (error) throw error;
      return parseStatus(data, sub?.endpoint ?? null);
    },
  });

  const refresh = useCallback(() => {
    setPermission(notificationPermission());
    return queryClient.invalidateQueries({ queryKey: ["push-status", userId] });
  }, [queryClient, userId]);

  const save = useCallback(
    async (sub: PushSubscription, prefs: PushPrefs = {}) => {
      const keys = subscriptionKeys(sub);
      const { error } = await supabase.rpc("save_push_subscription", {
        _endpoint: keys.endpoint,
        _p256dh: keys.p256dh,
        _auth: keys.auth,
        _user_agent: navigator.userAgent.slice(0, 300),
        _notify_sales: prefs.sales,
        _notify_attendance: prefs.attendance,
      });
      if (error) throw error;
      if (userId) rememberEndpoint(userId, keys.endpoint);
    },
    [userId],
  );

  const enableMutation = useMutation({
    mutationFn: async (pending: Promise<PushSubscription>) => {
      let sub: PushSubscription;
      try {
        sub = await pending;
      } catch (err) {
        throw new Error(subscribeErrorMessage(err));
      }
      await save(sub);
    },
    onSettled: () => void refresh(),
  });
  const { mutate: mutateEnable } = enableMutation;

  /** Chamar direto no onClick: a inscrição tem de nascer do toque (exigência do iPhone). */
  const enable = useCallback(() => {
    const reg = registration.current;
    if (!reg) return;
    const pending = subscribeDevice(reg);
    pending.catch(() => {
      /* tratado no mutationFn; evita aviso de promessa rejeitada sem tratamento */
    });
    mutateEnable(pending);
  }, [mutateEnable]);

  const prefsMutation = useMutation({
    mutationFn: async (prefs: PushPrefs) => {
      const sub = await currentSubscription();
      if (!sub) throw new Error("Este aparelho não está inscrito. Toque em Ativar neste aparelho.");
      await save(sub, prefs);
    },
    onSettled: () => void refresh(),
  });

  const disableMutation = useMutation({
    mutationFn: async () => {
      const sub = await currentSubscription();
      if (sub) {
        const { error } = await supabase.rpc("remove_push_subscription", { _endpoint: sub.endpoint });
        if (error) throw error;
      }
      // a inscrição do navegador continua: outra conta neste mesmo aparelho pode estar usando
      if (userId) rememberEndpoint(userId, null);
    },
    onSettled: () => void refresh(),
  });

  const testMutation = useMutation({
    mutationFn: async (): Promise<PushTestOutcome> => {
      const { data: id, error } = await supabase.rpc("send_push_test");
      if (error) throw error;
      for (let i = 0; i < 12; i++) {
        await sleep(1000);
        const { data } = await supabase.rpc("get_push_test_result", { _id: id });
        const outcome = parseTestOutcome(data);
        if (outcome) return outcome;
      }
      return { kind: "queued" };
    },
    onSettled: () => void refresh(),
  });

  return {
    support,
    permission,
    ready,
    status: status.data,
    loading: status.isLoading,
    enable,
    enabling: enableMutation.isPending,
    enableError: enableMutation.error,
    setPrefs: prefsMutation.mutate,
    savingPrefs: prefsMutation.isPending,
    disable: disableMutation.mutate,
    disabling: disableMutation.isPending,
    sendTest: testMutation.mutateAsync,
    testing: testMutation.isPending,
  };
}
