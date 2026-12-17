import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { brtDate } from '@/lib/brt';
import { rfmKeys } from './useRFMOverview';

/** Um dia do histórico: quantidade de clientes por segmento. */
export interface RFMHistoryDay {
  date: string; // AAAA-MM-DD
  segments: Record<string, number>;
}

export interface RFMHistory {
  days: RFMHistoryDay[];
  /** Dias (AAAA-MM-DD) em que a régua mudou: a troca de segmento nesses dias não é queda nem alta real. */
  ruleChanges: string[];
}

/**
 * Evolução dos segmentos (agregada no banco por `get_rfm_history`, uma linha por dia × segmento) e o dia da
 * última troca de régua (`rfm_settings.updated_at`), para o gráfico marcar que aquele salto não é movimento real.
 */
export function useRFMHistory(integrationId: string, enabled = true) {
  return useQuery<RFMHistory>({
    queryKey: rfmKeys.history(integrationId),
    enabled: !!integrationId && enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const [hist, settings] = await Promise.all([
        supabase.rpc('get_rfm_history', { p_integration_id: integrationId }),
        supabase.from('rfm_settings').select('updated_at').eq('integration_id', integrationId).maybeSingle(),
      ]);
      if (hist.error) throw hist.error;

      const byDate = new Map<string, Record<string, number>>();
      for (const row of hist.data ?? []) {
        const day = byDate.get(row.reference_date) ?? {};
        day[row.segment_name || 'Outros'] = Number(row.total) || 0;
        byDate.set(row.reference_date, day);
      }
      const days = [...byDate.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map(([date, segments]) => ({ date, segments }));

      // o 1º cálculo no dia da troca (ou depois) é o que mudou de régua; sem tabela/linha = sem marca
      const ruleChanges: string[] = [];
      const changedOn = settings.error ? null : settings.data?.updated_at;
      if (changedOn) {
        const day = brtDate(changedOn);
        const first = days.find((d) => d.date >= day);
        if (first) ruleChanges.push(first.date);
      }
      return { days, ruleChanges };
    },
  });
}
