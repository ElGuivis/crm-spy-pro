import { AlertOctagon, AlertTriangle, Info } from 'lucide-react';
import type { RFMAlert } from '@/lib/rfm/types';
import { fmtDay } from '@/lib/rfm/format';
import { cn } from '@/lib/utils';

const SEVERITY = {
  critical: { icon: AlertOctagon, label: 'Urgente', cls: 'border-[#dc3c3d]/60 bg-[#dc3c3d]/5', ink: 'text-[#b42c2d] dark:text-[#f07171]' },
  warning: { icon: AlertTriangle, label: 'Atenção', cls: 'border-[#f2a600]/60 bg-[#f2a600]/5', ink: 'text-[#8a5a00] dark:text-[#f0b93a]' },
  info: { icon: Info, label: 'Bom sinal', cls: 'border-border bg-muted/30', ink: 'text-muted-foreground' },
} as const;

/** Avisos do último cálculo (o que pede ação agora). Cor sempre com ícone e rótulo. */
export function RFMAlerts({ alerts }: { alerts: RFMAlert[] }) {
  if (alerts.length === 0) {
    return <p className="text-sm text-muted-foreground">Nenhum aviso no último cálculo.</p>;
  }
  const order = { critical: 0, warning: 1, info: 2 } as const;
  const sorted = [...alerts].sort((a, b) => order[a.severity] - order[b.severity]);

  return (
    <ul className="space-y-2" aria-label="Avisos">
      {sorted.map((a) => {
        const s = SEVERITY[a.severity] ?? SEVERITY.info;
        const Icon = s.icon;
        return (
          <li key={a.id} className={cn('flex gap-3 rounded-md border p-3', s.cls)}>
            <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', s.ink)} aria-hidden />
            <div className="min-w-0 space-y-0.5">
              <p className="text-sm">
                <span className={cn('mr-1.5 text-xs font-medium', s.ink)}>{s.label}:</span>
                <span className="font-medium">{a.title}</span>
              </p>
              {a.description && <p className="text-sm text-muted-foreground">{a.description}</p>}
              <p className="text-xs text-muted-foreground">{fmtDay(a.reference_date)}</p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
