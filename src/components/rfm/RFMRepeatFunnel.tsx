import { useMemo } from 'react';
import type { RFMOverview } from '@/lib/rfm/types';
import { int, pct } from '@/lib/rfm/format';

interface Stage {
  label: string;
  customers: number;
  /** % de quem estava na etapa anterior. */
  fromPrev: number | null;
}

/**
 * "Da 1ª à 5ª compra": quantos clientes ativos chegaram a cada número de pedidos na janela.
 * Sai da própria matriz (soma das colunas por nota de frequência): nenhuma consulta a mais.
 */
export function RFMRepeatFunnel({ overview }: { overview: RFMOverview }) {
  const months = overview.settings.window_months;
  const b = overview.effective?.bounds.frequency;

  const stages = useMemo<Stage[]>(() => {
    if (!b) return [];
    const byF = [0, 0, 0, 0, 0];
    for (const c of overview.grid) if (c.f >= 1 && c.f <= 5) byF[c.f - 1] += c.customers;
    const atLeast = (k: number) => byF.slice(k - 1).reduce((a, v) => a + v, 0);
    const labels = ['1 pedido ou mais', `${b[0]} pedidos ou mais`, `${b[1]} pedidos ou mais`, `${b[2]} pedidos ou mais`, `${b[3]} pedidos ou mais`];
    const out: Stage[] = [];
    for (let k = 1; k <= 5; k++) {
      const customers = atLeast(k);
      const prev = out[k - 2]?.customers ?? null;
      out.push({ label: labels[k - 1], customers, fromPrev: prev ? (customers / prev) * 100 : null });
    }
    return out;
  }, [overview.grid, b]);

  if (stages.length === 0 || stages[0].customers === 0) {
    return <p className="text-sm text-muted-foreground">Sem clientes ativos para montar esta análise.</p>;
  }
  const max = stages[0].customers;

  return (
    <div className="space-y-4">
      <p className="max-w-prose text-sm text-muted-foreground">
        Dos clientes que compraram nos últimos {months} meses, quantos chegaram a cada número de pedidos.
        O passo mais difícil costuma ser da 1ª para a 2ª compra: é onde o grupo “Garantir a 2ª compra” age.
      </p>
      <ol className="space-y-3">
        {stages.map((s, i) => (
          <li key={s.label} className="space-y-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
              <span className="font-medium">{s.label}</span>
              <span className="tabular-nums">
                <span className="font-semibold">{int(s.customers)}</span>
                <span className="text-muted-foreground"> clientes</span>
              </span>
            </div>
            <div className="h-3 w-full rounded-full bg-muted" aria-hidden>
              <div
                className="h-full rounded-full bg-[#257de0] dark:bg-[#338ced]"
                style={{ width: `${Math.max(s.customers > 0 ? 1.5 : 0, (s.customers / max) * 100)}%` }}
              />
            </div>
            {i > 0 && s.fromPrev !== null && (
              <p className="text-xs text-muted-foreground">
                {pct(s.fromPrev)} dos clientes da etapa anterior ({stages[i - 1].label})
              </p>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
