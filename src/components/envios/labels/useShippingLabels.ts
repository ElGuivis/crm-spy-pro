import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import type { DaceData } from '@/lib/shipping-labels/dace-data';

// Contrato da função `shipping-labels` (supabase/functions/shipping-labels/labels.ts)
export type LabelProvider = 'enviali' | 'melhor_envio';

export interface ReadyLabel {
  provider: LabelProvider;
  id: string;
  integrationId: string;
  storeName: string;
  orderNumber: string | null;
  recipient: string | null;
  city: string | null;
  service: string | null;
  trackingCode: string | null;
  createdAt: string | null;
  expiresAt: string | null;
  canPrint: boolean;
  needsDace: boolean;
  daceFormat: 'label' | 'a4';
  /** dados da DACE resumida prontos (Melhor Envio); null = a tela lê o PDF da DACE */
  dace: DaceData | null;
  note: string | null;
  printedAt: string | null;
  printCount: number;
}

export interface LabelSource {
  provider: LabelProvider;
  integrationId: string;
  name: string;
  ok: boolean;
  error?: string;
  /** lista veio cortada (há mais etiquetas do que as mostradas) */
  warning?: string;
}

export const PROVIDER_NAME: Record<LabelProvider, string> = { enviali: 'Enviali', melhor_envio: 'Melhor Envio' };
export const labelKey = (l: Pick<ReadyLabel, 'provider' | 'id'>) => `${l.provider}:${l.id}`;

/** Mensagem de erro da função (o corpo JSON vem em error.context) */
export async function functionError(error: unknown): Promise<string> {
  const ctx = (error as { context?: Response } | null)?.context;
  if (ctx && typeof ctx.json === 'function') {
    try {
      const body = await ctx.clone().json() as { error?: unknown };
      if (typeof body.error === 'string' && body.error) return body.error;
    } catch { /* corpo não é JSON */ }
  }
  return error instanceof Error ? error.message : 'Erro desconhecido';
}

export function useShippingLabels() {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ['shipping-labels', tenantId],
    enabled: !!tenantId,
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke('shipping-labels', { body: { action: 'list' } });
      if (error) throw new Error(await functionError(error));
      const body = data as { labels?: ReadyLabel[]; sources?: LabelSource[] };
      return { labels: body.labels ?? [], sources: body.sources ?? [] };
    },
  });
}

/** Baixa o PDF da etiqueta ou da DACE pela função (as plataformas exigem o token da loja) */
export async function fetchLabelFile(label: ReadyLabel, kind: 'label' | 'dace'): Promise<ArrayBuffer> {
  const { data, error } = await supabase.functions.invoke('shipping-labels', {
    body: { action: 'file', provider: label.provider, integrationId: label.integrationId, id: label.id, kind },
  });
  if (error) throw new Error(await functionError(error));
  if (!(data instanceof Blob)) throw new Error('A função não devolveu um PDF');
  return data.arrayBuffer();
}

export async function markLabelsPrinted(labels: ReadyLabel[]): Promise<void> {
  if (!labels.length) return;
  const items = labels.map((l) => ({ provider: l.provider, id: l.id, integrationId: l.integrationId, orderNumber: l.orderNumber }));
  const { error } = await supabase.functions.invoke('shipping-labels', { body: { action: 'mark', items } });
  if (error) throw new Error(await functionError(error));
}
