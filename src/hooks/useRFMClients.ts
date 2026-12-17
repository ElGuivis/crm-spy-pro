import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { brtDate, brtDateAfter } from '@/lib/brt';
import type { RFMGroupKey } from '@/lib/rfm/types';
import { rfmKeys } from './useRFMOverview';

/**
 * Colunas que a lista e o detalhe do cliente usam (nada além disso vem do servidor). Vêm da view `customer_rfm_clients`
 * (snapshot + lucro); o lucro só chega para dono/admin (RLS de `customer_rfm_profit`), para os demais vem null.
 */
const CLIENT_COLUMNS =
  'id, customer_id, customer_name, customer_email, customer_phone, customer_doc, last_order_date, first_purchase_date, ' +
  'recency_days, orders_count, revenue_total, aov, avg_order_interval_days, orders_in_window, revenue_in_window, ' +
  'coupon_orders_in_window, r_score, f_score, m_score, segment_name, priority_group, in_window, ' +
  'predicted_next_purchase_date, purchase_probability_30d, profit_in_window, orders_missing_cost';

export interface RFMClientRow {
  id: string;
  customer_id: string;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  customer_doc: string | null;
  last_order_date: string | null;
  first_purchase_date: string | null;
  recency_days: number | null;
  orders_count: number | null;
  revenue_total: number | null;
  aov: number | null;
  avg_order_interval_days: number | null;
  orders_in_window: number | null;
  revenue_in_window: number | null;
  coupon_orders_in_window: number | null;
  r_score: number | null;
  f_score: number | null;
  m_score: number | null;
  segment_name: string | null;
  priority_group: string | null;
  in_window: boolean;
  predicted_next_purchase_date: string | null;
  purchase_probability_30d: number | null;
  /** Lucro dos pedidos da janela (regra da aba Lucro real); null = sem permissão ou ainda não calculado. */
  profit_in_window: number | null;
  orders_missing_cost: number | null;
}

export type RFMClientBase = 'ativa' | 'historica' | 'todas';
export type RFMClientSort = 'revenue_window' | 'revenue_total' | 'recent' | 'oldest' | 'orders' | 'profit';

export interface RFMClientFilter {
  base: RFMClientBase;
  group: RFMGroupKey | null;
  segment: string | null;
  cell: { r: number; f: number } | null;
  search: string;
  sort: RFMClientSort;
}

export const EMPTY_CLIENT_FILTER: RFMClientFilter = {
  base: 'ativa', group: null, segment: null, cell: null, search: '', sort: 'revenue_window',
};

export const SORT_LABEL: Record<RFMClientSort, string> = {
  revenue_window: 'Mais gasto na janela',
  revenue_total: 'Mais gasto desde sempre',
  recent: 'Compra mais recente',
  oldest: 'Mais tempo sem comprar',
  orders: 'Mais pedidos na janela',
  profit: 'Mais lucro na janela',
};

const SORT_COLUMN: Record<RFMClientSort, { column: string; ascending: boolean }> = {
  revenue_window: { column: 'revenue_in_window', ascending: false },
  revenue_total: { column: 'revenue_total', ascending: false },
  recent: { column: 'recency_days', ascending: true },
  oldest: { column: 'recency_days', ascending: false },
  orders: { column: 'orders_in_window', ascending: false },
  profit: { column: 'profit_in_window', ascending: false },
};

export const CLIENT_PAGE_SIZE = 25;

/** Texto da busca sem os caracteres que quebram o filtro `or` do PostgREST. */
function searchClause(raw: string): string | null {
  const text = raw.replace(/[,()*%\\:"'.]/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length < 2) return null;
  const parts = [`customer_name.ilike.%${text}%`, `customer_email.ilike.%${text}%`];
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 3) parts.push(`customer_phone.ilike.%${digits}%`, `customer_doc.ilike.%${digits}%`);
  return parts.join(',');
}

/** Lista de clientes paginada NO SERVIDOR (25 por página, com total exato). */
export function useRFMClients(integrationId: string, filter: RFMClientFilter, page: number) {
  return useQuery({
    queryKey: [...rfmKeys.clients(integrationId), filter, page],
    enabled: !!integrationId,
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = supabase
        .from('customer_rfm_clients')
        .select(CLIENT_COLUMNS, { count: 'exact' })
        .eq('integration_id', integrationId);
      if (filter.base === 'ativa') q = q.eq('in_window', true);
      if (filter.base === 'historica') q = q.eq('in_window', false);
      if (filter.group) q = q.eq('priority_group', filter.group);
      if (filter.segment) q = q.eq('segment_name', filter.segment);
      if (filter.cell) q = q.eq('r_score', filter.cell.r).eq('f_score', filter.cell.f);
      const or = searchClause(filter.search);
      if (or) q = q.or(or);
      const sort = SORT_COLUMN[filter.sort];
      const from = page * CLIENT_PAGE_SIZE;
      const { data, error, count } = await q
        .order(sort.column, { ascending: sort.ascending, nullsFirst: false })
        .order('id', { ascending: true })
        .range(from, from + CLIENT_PAGE_SIZE - 1);
      if (error) throw error;
      return { rows: (data ?? []) as unknown as RFMClientRow[], total: count ?? 0 };
    },
  });
}

/**
 * "Quem deve voltar a comprar logo": quem comprou 2+ vezes e tem a próxima compra prevista entre 15 dias atrás e
 * 30 dias à frente (pelo intervalo médio da própria pessoa). Só os 50 primeiros, ordenados no servidor.
 */
export function useRFMUpcoming(integrationId: string, enabled: boolean) {
  return useQuery({
    queryKey: rfmKeys.upcoming(integrationId),
    enabled: !!integrationId && enabled,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('customer_rfm_clients')
        .select(CLIENT_COLUMNS)
        .eq('integration_id', integrationId)
        .eq('in_window', true)
        .gte('predicted_next_purchase_date', brtDateAfter(-15))
        .lte('predicted_next_purchase_date', brtDateAfter(30))
        .order('predicted_next_purchase_date', { ascending: true })
        .order('id', { ascending: true })
        .limit(50);
      if (error) throw error;
      return { rows: (data ?? []) as unknown as RFMClientRow[], today: brtDate() };
    },
  });
}
