import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

export type BoundsDraft = [number | null, number | null, number | null, number | null];

interface RFMBoundsFieldsProps {
  value: BoundsDraft;
  onChange: (next: BoundsDraft) => void;
  /** Rótulo de cada um dos 4 campos, na ordem do limite (b0..b3). */
  labels: [string, string, string, string];
  /** Texto curto depois do número ("dias", "pedidos", "R$"). */
  unit: string;
  problem: string | null;
  step?: number;
}

/** 4 números crescentes de uma régua, com o problema (se houver) anunciado para leitor de tela. */
export function RFMBoundsFields({ value, onChange, labels, unit, problem, step = 1 }: RFMBoundsFieldsProps) {
  const id = useId();
  const set = (i: number, raw: string) => {
    const next = [...value] as BoundsDraft;
    const n = raw === '' ? null : Number(raw);
    next[i] = n === null || Number.isNaN(n) ? null : n;
    onChange(next);
  };

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {labels.map((label, i) => (
          <div key={label} className="space-y-1">
            <Label htmlFor={`${id}-${i}`} className="text-xs text-muted-foreground">{label}</Label>
            <div className="flex items-center gap-1.5">
              <Input
                id={`${id}-${i}`}
                name={`${id}-${i}`}
                autoComplete="off"
                type="number"
                inputMode="numeric"
                min={0}
                step={step}
                value={value[i] ?? ''}
                onChange={(e) => set(i, e.target.value)}
                aria-invalid={!!problem}
                aria-describedby={problem ? `${id}-err` : undefined}
                className="h-9 tabular-nums"
              />
              <span className="shrink-0 text-xs text-muted-foreground">{unit}</span>
            </div>
          </div>
        ))}
      </div>
      {problem && (
        <p id={`${id}-err`} role="alert" className="text-xs text-destructive">{problem}</p>
      )}
    </div>
  );
}
