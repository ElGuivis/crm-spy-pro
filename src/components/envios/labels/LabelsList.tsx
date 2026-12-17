import { memo } from 'react';
import { Checkbox } from '@/components/ui/checkbox';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { labelKey, PROVIDER_NAME, type ReadyLabel } from './useShippingLabels';

function shortDateTime(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function shortDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
}

interface LabelsListProps {
  labels: ReadyLabel[];
  selected: Set<string>;
  onToggle: (key: string, checked: boolean) => void;
  onToggleAll: (keys: string[], checked: boolean) => void;
  disabled?: boolean;
}

export function LabelsList({ labels, selected, onToggle, onToggleAll, disabled }: LabelsListProps) {
  const printable = labels.filter((l) => l.canPrint).map(labelKey);
  const allChecked = printable.length > 0 && printable.every((k) => selected.has(k));
  const someChecked = !allChecked && printable.some((k) => selected.has(k));

  return (
    <div className="rounded-lg border bg-card">
      <div className="flex items-center gap-3 border-b px-4 py-2.5 text-sm text-muted-foreground">
        <Checkbox
          checked={allChecked ? true : someChecked ? 'indeterminate' : false}
          onCheckedChange={(c) => onToggleAll(printable, c === true)}
          disabled={disabled || printable.length === 0}
          aria-label="Selecionar todas as etiquetas desta lista"
        />
        <span>{printable.length === labels.length ? `${labels.length} etiquetas` : `${printable.length} de ${labels.length} podem ser impressas`}</span>
      </div>
      <ul className="divide-y">
        {labels.map((l) => (
          <LabelRow key={labelKey(l)} label={l} checked={selected.has(labelKey(l))} onToggle={onToggle} disabled={disabled} />
        ))}
      </ul>
    </div>
  );
}

const LabelRow = memo(function LabelRow({ label: l, checked, onToggle, disabled }: {
  label: ReadyLabel; checked: boolean; onToggle: (key: string, checked: boolean) => void; disabled?: boolean;
}) {
  const key = labelKey(l);
  const id = `label-${key.replace(/[^a-z0-9]/gi, '-')}`;
  const printed = shortDateTime(l.printedAt);
  const expires = shortDate(l.expiresAt);
  return (
    <li className={cn('flex items-start gap-3 px-4 py-3', !l.canPrint && 'opacity-70', checked && 'bg-primary/5')}>
      <Checkbox
        id={id}
        className="mt-1"
        checked={checked}
        disabled={disabled || !l.canPrint}
        onCheckedChange={(c) => onToggle(key, c === true)}
        aria-label={`Selecionar ${l.orderNumber ? `pedido ${l.orderNumber}` : 'etiqueta'}`}
      />
      <label htmlFor={id} className={cn('grid min-w-0 flex-1 gap-1 md:grid-cols-[7rem_minmax(0,1fr)_minmax(0,14rem)_11rem] md:items-center md:gap-4', l.canPrint && 'cursor-pointer')}>
        <span className="text-base font-semibold tabular-nums">{l.orderNumber ? `#${l.orderNumber}` : 'Sem pedido'}</span>
        <span className="min-w-0">
          <span className="block truncate font-medium">{l.recipient ?? 'Destinatário não informado'}</span>
          {l.city && <span className="block truncate text-sm text-muted-foreground">{l.city}</span>}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm">
          <Badge variant={l.provider === 'enviali' ? 'secondary' : 'outline'} className="shrink-0">{PROVIDER_NAME[l.provider]}</Badge>
          {l.service && <span className="truncate text-muted-foreground">{l.service}</span>}
          {l.trackingCode && <span className="w-full truncate text-xs tabular-nums text-muted-foreground">{l.trackingCode}</span>}
        </span>
        <span className="text-sm md:text-right">
          {!l.canPrint ? (
            <span className="text-amber-700 dark:text-amber-400">{l.note ?? 'Ainda não pode ser impressa'}</span>
          ) : printed ? (
            <span className="text-emerald-700 dark:text-emerald-400">
              Impressa {printed}{l.printCount > 1 ? ` (${l.printCount} vezes)` : ''}
            </span>
          ) : (
            <span className="text-muted-foreground">{expires ? `Vence ${expires}` : 'Pronta'}</span>
          )}
          {l.canPrint && !l.needsDace && <span className="block text-xs text-muted-foreground">Com nota fiscal (sem DACE)</span>}
        </span>
      </label>
    </li>
  );
});
