import { useEffect, useId } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { fetchRFMOverview } from '@/lib/rfm/api';
import type { RFMOverview } from '@/lib/rfm/types';

/** Chaves das consultas da Matriz RFM de uma loja (a invalidação usa o prefixo). */
export const rfmKeys = {
  overview: (id: string) => ['rfm-overview', id] as const,
  clients: (id: string) => ['rfm-clients', id] as const,
  history: (id: string) => ['rfm-history', id] as const,
  upcoming: (id: string) => ['rfm-upcoming', id] as const,
};

/** Recarrega tudo o que a tela mostra de uma loja (depois de recalcular, salvar a régua ou chegar evento). */
export function invalidateRFM(queryClient: QueryClient, integrationId: string): void {
  for (const key of Object.values(rfmKeys)) {
    void queryClient.invalidateQueries({ queryKey: key(integrationId) });
  }
  // públicos RFM mostram contagens que mudam com o cálculo
  void queryClient.invalidateQueries({ queryKey: ['rfm-audiences', integrationId] });
}

/** Erro de "função ainda não publicada no banco" (a reforma sobe em partes). */
export function isMissingFunctionError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /could not find the function|does not exist|PGRST202|schema cache/i.test(msg);
}

/**
 * Visão geral da Matriz RFM (agregados calculados no banco). `data === null` = loja ainda sem cálculo.
 * Também escuta o Realtime da tabela de clientes para atualizar sozinha quando o cálculo diário grava.
 */
export function useRFMOverview(integrationId: string) {
  const query = useQuery<RFMOverview | null>({
    queryKey: rfmKeys.overview(integrationId),
    queryFn: () => fetchRFMOverview(integrationId),
    enabled: !!integrationId,
    staleTime: 60_000,
    retry: (count, err) => !isMissingFunctionError(err) && count < 2,
  });
  useRFMRealtime(integrationId);
  return query;
}

/**
 * O cálculo grava milhares de linhas: junta os eventos e recarrega uma vez só (4 s depois do último).
 * Nome de canal com useId: dois consumidores na mesma tela não disputam o mesmo canal.
 */
function useRFMRealtime(integrationId: string) {
  const queryClient = useQueryClient();
  const instanceId = useId();

  useEffect(() => {
    if (!integrationId) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const channel = supabase
      .channel(`rfm-snapshots-${integrationId}-${instanceId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'customer_rfm_snapshots', filter: `integration_id=eq.${integrationId}` },
        () => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => invalidateRFM(queryClient, integrationId), 4000);
        },
      )
      .subscribe();

    return () => {
      if (timer) clearTimeout(timer);
      void supabase.removeChannel(channel);
    };
  }, [integrationId, queryClient, instanceId]);
}
