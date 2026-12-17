import { useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Minus } from 'lucide-react';
import type { RFMOverview, RFMTransition } from '@/lib/rfm/types';
import { brl, int } from '@/lib/rfm/format';
import { RFMAlerts } from './RFMAlerts';
import { RFMEvolution } from './RFMEvolution';
import { styleOfSegment } from './groupStyles';
import { cn } from '@/lib/utils';

const DIRECTION = {
  up: { icon: ArrowUpRight, label: 'subiu' },
  down: { icon: ArrowDownRight, label: 'caiu' },
  same: { icon: Minus, label: 'mesmo nível' },
} as const;

function SegmentTag({ name }: { name: string }) {
  const st = styleOfSegment(name);
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn('h-2 w-2 shrink-0 rounded-full', st?.solid ?? 'bg-muted-foreground')} aria-hidden />
      {name}
    </span>
  );
}

function TransitionRow({ t }: { t: RFMTransition }) {
  const d = DIRECTION[t.direction] ?? DIRECTION.same;
  const Icon = d.icon;
  return (
    <li className="flex flex-col gap-1 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
      <span className="flex flex-wrap items-center gap-1.5">
        <SegmentTag name={t.from} />
        <ArrowRight className="h-3.5 w-3.5 text-muted-foreground" aria-label="para" />
        <SegmentTag name={t.to} />
      </span>
      <span className="flex items-center gap-3 tabular-nums text-muted-foreground">
        <span><span className="font-medium text-foreground">{int(t.customers)}</span> {t.customers === 1 ? 'cliente' : 'clientes'}</span>
        <span className="hidden sm:inline">{brl(t.revenue)}</span>
        <span className="inline-flex items-center gap-1 text-foreground">
          <Icon className="h-4 w-4" aria-hidden />
          {d.label}
        </span>
      </span>
    </li>
  );
}

/** "O que mudou": quem subiu (comprou) × quem caiu (ficou sem comprar), principais mudanças, avisos e evolução. */
export function RFMMovement({ integrationId, overview }: { integrationId: string; overview: RFMOverview }) {
  const [showAll, setShowAll] = useState(false);
  const m = overview.movement;
  const sorted = [...m.transitions].sort((a, b) => b.customers - a.customers);
  const visible = showAll ? sorted : sorted.slice(0, 6);

  return (
    <Card>
      <CardHeader>
        <h2 className="text-lg font-semibold leading-none tracking-tight">O que mudou nos últimos {m.days} dias</h2>
        <CardDescription className="max-w-prose">
          Subir = o cliente comprou de novo. Cair = ficou sem comprar e o tempo o levou para outro segmento.
          Troca de régua não conta aqui.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <dl className="grid grid-cols-2 gap-3">
          <div className="rounded-lg border p-3">
            <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <ArrowUpRight className="h-4 w-4 text-[#006c10] dark:text-[#53c556]" aria-hidden />
              Subiram
            </dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">{int(m.up)}</dd>
            <dd className="text-xs text-muted-foreground">compraram de novo</dd>
          </div>
          <div className="rounded-lg border p-3">
            <dt className="flex items-center gap-1.5 text-sm text-muted-foreground">
              <ArrowDownRight className="h-4 w-4 text-[#b42c2d] dark:text-[#f07171]" aria-hidden />
              Caíram
            </dt>
            <dd className="mt-1 text-2xl font-semibold tabular-nums">{int(m.down)}</dd>
            <dd className="text-xs text-muted-foreground">ficaram sem comprar</dd>
          </div>
        </dl>

        <div className="space-y-2">
          <h3 className="font-medium">Principais mudanças</h3>
          {sorted.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhuma mudança de segmento no período.</p>
          ) : (
            <>
              <ul className="divide-y">
                {visible.map((t) => <TransitionRow key={`${t.from}>${t.to}`} t={t} />)}
              </ul>
              {sorted.length > 6 && (
                <Button variant="ghost" size="sm" onClick={() => setShowAll((v) => !v)}>
                  {showAll ? 'Mostrar menos' : `Ver todas (${sorted.length})`}
                </Button>
              )}
            </>
          )}
        </div>

        <div className="space-y-2">
          <h3 className="font-medium">Avisos</h3>
          <RFMAlerts alerts={overview.alerts} />
        </div>

        <RFMEvolution integrationId={integrationId} />
      </CardContent>
    </Card>
  );
}
