import { useId } from 'react';
import { Info } from 'lucide-react';
import type { RFMGroupKey, RFMOverview } from '@/lib/rfm/types';
import { RFM_GROUPS, RFM_MIN_CUSTOMERS } from '@/lib/rfm/segments';
import { pickUrgentGroup } from './rfmActionsLib';
import { RFMGroupActionCard } from './RFMGroupActionCard';
import { RFMHistoricCard } from './RFMHistoricCard';

interface RFMNextStepsProps {
  integrationId: string;
  overview: RFMOverview;
  onShowGroup?: (key: RFMGroupKey) => void;
  onShowHistoric?: () => void;
}

/**
 * "O que fazer agora": os 4 grupos de prioridade com o próximo passo e os atalhos para público,
 * campanha e automação, mais a base histórica à parte (só e-mail).
 */
export function RFMNextSteps({ integrationId, overview, onShowGroup, onShowHistoric }: RFMNextStepsProps) {
  const headingId = useId();
  const urgent = pickUrgentGroup(overview.groups);
  const active = overview.totals.customers_active;
  const months = overview.settings.window_months;
  const smallBase = active > 0 && active < RFM_MIN_CUSTOMERS;

  return (
    <section aria-labelledby={headingId} className="space-y-4">
      <div>
        <h2 id={headingId} className="text-lg font-semibold">O que fazer agora</h2>
        <p className="text-sm text-muted-foreground">
          Cada cliente está em um grupo só. Os botões abrem a campanha com o público já escolhido; nada é enviado sem você revisar.
        </p>
      </div>

      {smallBase && (
        <div role="note" className="flex gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>
            Base pequena: só {active.toLocaleString('pt-BR')} {active === 1 ? 'cliente comprou' : 'clientes compraram'} nos últimos {months} meses.
            Com poucos clientes os grupos mudam muito a cada compra, então use as sugestões com cautela.
          </p>
        </div>
      )}

      {active === 0 ? (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          Ninguém comprou nos últimos {months} meses, então os grupos estão vazios. Quem comprou antes disso está na base histórica abaixo.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {RFM_GROUPS.map((g) => (
            <RFMGroupActionCard
              key={g.key}
              integrationId={integrationId}
              overview={overview}
              groupKey={g.key}
              urgent={g.key === urgent}
              onShowGroup={onShowGroup}
            />
          ))}
        </div>
      )}

      {overview.totals.customers_historic > 0 && (
        <RFMHistoricCard integrationId={integrationId} overview={overview} onShowHistoric={onShowHistoric} />
      )}
    </section>
  );
}
