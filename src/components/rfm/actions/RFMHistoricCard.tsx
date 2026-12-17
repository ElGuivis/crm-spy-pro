import { useId, useState } from 'react';
import { Archive, Eye, Loader2, Mail, UsersRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { RFMOverview } from '@/lib/rfm/types';
import { RFM_HISTORIC } from '@/lib/rfm/segments';
import { HISTORIC_RULES } from './rfmActionsLib';
import { money } from './rfmActionsStyle';
import { useAudienceAction, type AudienceTarget } from './useAudienceAction';

interface Props {
  integrationId: string;
  overview: RFMOverview;
  onShowHistoric?: () => void;
}

/** Quem não compra dentro da janela: fora da matriz e SÓ e-mail (nunca WhatsApp, por segurança do número). */
export function RFMHistoricCard({ integrationId, overview, onShowHistoric }: Props) {
  const titleId = useId();
  const { run, isPending } = useAudienceAction(integrationId);
  const [busy, setBusy] = useState<AudienceTarget | null>(null);
  const count = overview.totals.customers_historic;
  const months = overview.settings.window_months;
  const label = RFM_HISTORIC.title;

  const act = async (target: AudienceTarget) => {
    setBusy(target);
    await run(label, HISTORIC_RULES, target);
    setBusy(null);
  };

  return (
    <article aria-labelledby={titleId} className="rounded-xl border border-dashed bg-muted/30 p-4 sm:p-5">
      <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="min-w-0 space-y-1.5 md:max-w-[60ch]">
          <div className="flex items-center gap-2">
            <Archive className="h-4 w-4 text-muted-foreground" aria-hidden />
            <h3 id={titleId} className="font-semibold">{RFM_HISTORIC.title}</h3>
          </div>
          <p className="text-sm">
            <span className="font-semibold tabular-nums">{count.toLocaleString('pt-BR')}</span>{' '}
            {count === 1 ? 'cliente' : 'clientes'} sem compra há mais de {months} meses
            {overview.totals.revenue_historic > 0 && (
              <span className="text-muted-foreground"> (compraram {money(overview.totals.revenue_historic)} no passado)</span>
            )}
            .
          </p>
          <p className="text-sm text-muted-foreground">{RFM_HISTORIC.action}</p>
          <p className="text-xs text-muted-foreground">
            No máximo 1 ou 2 tentativas de reativação por e-mail; sem resposta, deixe só na newsletter. {RFM_HISTORIC.why}
          </p>
        </div>
        {count > 0 && (
          <div className="flex shrink-0 flex-wrap gap-2 md:flex-col md:items-stretch">
            <Button size="sm" disabled={isPending} onClick={() => void act('email')}>
              {busy === 'email' ? <Loader2 className="animate-spin" aria-hidden /> : <Mail aria-hidden />}
              Campanha por e-mail
            </Button>
            <Button size="sm" variant="ghost" disabled={isPending} onClick={() => void act('audience')}>
              {busy === 'audience' ? <Loader2 className="animate-spin" aria-hidden /> : <UsersRound aria-hidden />}
              Criar público
            </Button>
            {onShowHistoric && (
              <Button size="sm" variant="ghost" onClick={onShowHistoric}>
                <Eye aria-hidden />Ver clientes
              </Button>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
