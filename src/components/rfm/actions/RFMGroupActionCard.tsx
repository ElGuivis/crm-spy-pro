import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Eye, Loader2, Mail, MessageCircle, UsersRound } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { RFMGroupKey, RFMOverview } from '@/lib/rfm/types';
import { groupInfo, segmentInfo } from '@/lib/rfm/segments';
import {
  automationsForGroup, channelHintForGroup, channelOrder, groupTotals, leadSegment, rulesForGroup,
  segmentsOfGroup, urgencyReason,
} from './rfmActionsLib';
import { GROUP_ACCENT, GROUP_EMPTY_TEXT, money, people } from './rfmActionsStyle';
import { useAudienceAction, type AudienceTarget } from './useAudienceAction';
import { pct } from '@/lib/rfm/format';
import { marginPct } from '@/lib/rfm/profit';

interface Props {
  integrationId: string;
  overview: RFMOverview;
  groupKey: RFMGroupKey;
  urgent: boolean;
  onShowGroup?: (key: RFMGroupKey) => void;
}

const CHANNEL = {
  whatsapp: { icon: MessageCircle, text: 'Campanha no WhatsApp' },
  email: { icon: Mail, text: 'Campanha por e-mail' },
} as const;

export function RFMGroupActionCard({ integrationId, overview, groupKey, urgent, onShowGroup }: Props) {
  const titleId = useId();
  const info = groupInfo(groupKey);
  const accent = GROUP_ACCENT[groupKey];
  const { customers, revenue, profit } = groupTotals(overview, groupKey);
  const { run, isPending } = useAudienceAction(integrationId);
  const [busy, setBusy] = useState<AudienceTarget | null>(null);

  if (customers === 0) {
    return (
      <article aria-labelledby={titleId} className="relative rounded-xl border border-dashed bg-card/60 p-4 pl-5">
        <span aria-hidden className={cn('absolute bottom-4 left-0 top-4 w-1 rounded-r opacity-40', accent.bar)} />
        <div className="flex items-baseline justify-between gap-3">
          <h3 id={titleId} className="font-semibold text-muted-foreground">{info.title}</h3>
          <span className="text-sm tabular-nums text-muted-foreground">0 clientes</span>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">{GROUP_EMPTY_TEXT[groupKey]}</p>
      </article>
    );
  }

  const segments = segmentsOfGroup(overview, groupKey).filter((s) => s.customers > 0);
  const lead = leadSegment(overview, groupKey);
  const leadInfo = segmentInfo(lead?.name);
  const human = segments.find((s) => segmentInfo(s.name)?.channel === 'whatsapp_humano');
  // Grupo misto (ex.: Recuperar): o canal do segmento que guia o próximo passo vem primeiro
  const hint = channelHintForGroup(groupKey);
  const leadPrefersWhatsApp = leadInfo?.channel === 'whatsapp' || leadInfo?.channel === 'whatsapp_humano';
  const channels = channelOrder(hint === 'both' && leadPrefersWhatsApp ? 'whatsapp' : hint);
  const months = overview.settings.window_months;

  const act = async (target: AudienceTarget) => {
    setBusy(target);
    await run(info.title, rulesForGroup(groupKey), target);
    setBusy(null);
  };

  return (
    <article
      aria-labelledby={titleId}
      className={cn('relative flex flex-col gap-3 rounded-xl border bg-card p-4 pl-5 sm:p-5 sm:pl-6', urgent && cn('border-2 shadow-sm', accent.ring))}
    >
      <span aria-hidden className={cn('absolute bottom-4 left-0 top-4 w-1 rounded-r', accent.bar)} />
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          {urgent && <Badge variant="outline" className={accent.badge}>Comece por aqui</Badge>}
          <h3 id={titleId} className="text-base font-semibold leading-tight">{info.title}</h3>
          <p className="text-sm text-muted-foreground">{info.goal}</p>
        </div>
        <div className="shrink-0 text-right">
          <p className="text-2xl font-semibold tabular-nums leading-none">{customers.toLocaleString('pt-BR')}</p>
          <p className="mt-1 text-xs text-muted-foreground">{customers === 1 ? 'cliente' : 'clientes'}</p>
        </div>
      </header>

      {urgent && <p className="text-sm font-medium">{urgencyReason(groupKey, customers, revenue, money, months)}</p>}

      <p className="text-xs text-muted-foreground">
        {money(revenue)} em compras nos últimos {months} meses
        {profit != null && revenue > 0 && <> · lucro de {money(profit)} ({pct(marginPct(profit, revenue))})</>}
      </p>

      <ul className="flex flex-wrap gap-1.5" aria-label={`Divisão de ${info.title} por segmento`}>
        {segments.map((s) => (
          <li key={s.name} className="rounded-md bg-muted px-2 py-0.5 text-xs">
            {s.name} <span className="font-semibold tabular-nums">{s.customers.toLocaleString('pt-BR')}</span>
          </li>
        ))}
      </ul>

      {leadInfo && (
        <div className="rounded-lg bg-muted/50 p-3">
          <p className="text-xs text-muted-foreground">Próximo passo para {leadInfo.name}</p>
          <p className="mt-0.5 text-sm">{leadInfo.action}</p>
          <dl className="mt-2 grid grid-cols-1 gap-x-3 gap-y-1 text-xs sm:grid-cols-2">
            <div><dt className="inline text-muted-foreground">Cupom: </dt><dd className="inline">{leadInfo.coupon}</dd></div>
            <div><dt className="inline text-muted-foreground">Contato: </dt><dd className="inline">{leadInfo.contact}</dd></div>
          </dl>
        </div>
      )}

      {human && (
        <p className="text-xs text-muted-foreground">
          {people(human.customers)} em “{human.name}” valem uma conversa pessoal: abra a lista e fale um a um.
        </p>
      )}

      <div className="mt-auto flex flex-col gap-2 pt-1">
        <div className="flex flex-wrap gap-2">
          {channels.map((channel, i) => {
            const c = CHANNEL[channel];
            return (
              <Button key={channel} size="sm" variant={i === 0 ? 'default' : 'outline'} disabled={isPending} onClick={() => void act(channel)}>
                {busy === channel ? <Loader2 className="animate-spin" aria-hidden /> : <c.icon aria-hidden />}
                {c.text}
              </Button>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-2">
          {onShowGroup && (
            <Button size="sm" variant="ghost" onClick={() => onShowGroup(groupKey)}>
              <Eye aria-hidden />Ver clientes
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={isPending} onClick={() => void act('audience')}>
            {busy === 'audience' ? <Loader2 className="animate-spin" aria-hidden /> : <UsersRound aria-hidden />}
            Criar público
          </Button>
        </div>
        {channels.length === 1 && (
          <p className="text-xs text-muted-foreground">Só e-mail: WhatsApp para este grupo arrisca o número da loja.</p>
        )}
        <p className="text-xs text-muted-foreground">
          Automação pronta:{' '}
          {automationsForGroup(groupKey).map((a, i) => (
            <span key={a.label}>
              {i > 0 && ' e '}
              <Link to={a.href} className="font-medium text-primary underline-offset-4 hover:underline focus-visible:underline">
                {a.label}
              </Link>
            </span>
          ))}{' '}
          (em Pós Venda)
        </p>
      </div>
    </article>
  );
}
