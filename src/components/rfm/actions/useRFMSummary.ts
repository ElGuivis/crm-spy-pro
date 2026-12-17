import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { fetchRFMOverview } from '@/lib/rfm/api';
import type { RFMOverview } from '@/lib/rfm/types';

const RFM_TYPES = ['loja_integrada', 'bling', 'bling_v3'];

export interface RFMSummaryData {
  integrationId: string;
  integrationName: string;
  overview: RFMOverview;
  /** Quantas lojas têm Matriz RFM calculada. */
  storeCount: number;
}

/**
 * Visão da Matriz RFM para o painel inicial: a loja com mais clientes ativos (agregados já prontos no servidor).
 * null = nenhuma loja com cálculo novo (o cartão cai no resumo antigo por segmento).
 */
export function useRFMSummary() {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ['rfm-summary-overview', tenantId],
    queryFn: async (): Promise<RFMSummaryData | null> => {
      const { data: integrations, error } = await supabase
        .from('integrations').select('id, name').eq('tenant_id', tenantId ?? '').in('type', RFM_TYPES);
      if (error) throw error;
      const found = await Promise.all((integrations ?? []).map(async (i) => {
        try {
          const overview = await fetchRFMOverview(i.id);
          return overview && overview.totals.customers_all > 0 ? { integrationId: i.id, integrationName: i.name, overview } : null;
        } catch {
          return null; // loja sem cálculo novo ou função ainda não publicada
        }
      }));
      const list = found
        .filter((x): x is Omit<RFMSummaryData, 'storeCount'> => x !== null)
        .sort((a, b) => b.overview.totals.customers_active - a.overview.totals.customers_active);
      return list.length ? { ...list[0], storeCount: list.length } : null;
    },
    enabled: !!tenantId,
    staleTime: 5 * 60_000,
    retry: false,
  });
}
