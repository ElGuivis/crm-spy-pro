import { useCallback, useMemo, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import type { RFMGridCell, RFMOverview } from '@/lib/rfm/types';
import { RFM_GROUPS } from '@/lib/rfm/segments';
import { windowText } from '@/lib/rfm/format';
import { frequencyShort, recencyShort } from '@/lib/rfm/rulers';
import { cellValue, profitOf, type MatrixMetric } from '@/lib/rfm/profit';
import { RFMMatrixCell } from './RFMMatrixCell';
import { RFMMatrixDetail } from './RFMMatrixDetail';
import { GROUP_STYLE } from './groupStyles';

interface RFMMatrixProps {
  integrationId: string;
  overview: RFMOverview;
  activeCell: { r: number; f: number } | null;
  onSelectCell: (cell: { r: number; f: number } | null) => void;
  onShowCellClients: (cell: { r: number; f: number }) => void;
}

const F_ROWS = [5, 4, 3, 2, 1] as const;
const R_COLS = [1, 2, 3, 4, 5] as const;

/** Matriz 5×5: recência (colunas, mais recente à direita) × pedidos (linhas, mais pedidos em cima). */
export function RFMMatrix({ integrationId, overview, activeCell, onSelectCell, onShowCellClients }: RFMMatrixProps) {
  const [chosen, setMetric] = useState<MatrixMetric>('customers');
  const hasProfit = profitOf(overview) !== null;
  const metric: MatrixMetric = chosen === 'profit' && !hasProfit ? 'customers' : chosen;
  const bounds = overview.effective?.bounds;

  const byKey = useMemo(() => {
    const m = new Map<string, RFMGridCell>();
    for (const c of overview.grid) m.set(`${c.r}-${c.f}`, c);
    return m;
  }, [overview.grid]);

  const max = useMemo(
    () => overview.grid.reduce((acc, c) => Math.max(acc, cellValue(c, metric)), 0),
    [overview.grid, metric],
  );

  const handleSelect = useCallback(
    (r: number, f: number) => onSelectCell(activeCell?.r === r && activeCell?.f === f ? null : { r, f }),
    [activeCell, onSelectCell],
  );

  if (!bounds) return null;
  const selected = activeCell ? byKey.get(`${activeCell.r}-${activeCell.f}`) ?? null : null;
  const months = overview.settings.window_months;

  return (
    <Card>
      <CardHeader className="gap-3 space-y-0 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold leading-none tracking-tight">Matriz de clientes</h2>
          <CardDescription className="max-w-prose">
            Cada quadrado junta quem tem a mesma recência e o mesmo número de pedidos. A cor é a do grupo de quem mais
            aparece ali. Toque num quadrado para ver os clientes e agir.
          </CardDescription>
        </div>
        <ToggleGroup
          type="single"
          value={metric}
          onValueChange={(v) => v && setMetric(v as MatrixMetric)}
          variant="outline"
          size="sm"
          aria-label="O que mostrar em cada quadrado"
          className="shrink-0 justify-start"
        >
          <ToggleGroupItem value="customers">Clientes</ToggleGroupItem>
          <ToggleGroupItem value="revenue">Receita</ToggleGroupItem>
          {hasProfit && <ToggleGroupItem value="profit">Lucro</ToggleGroupItem>}
        </ToggleGroup>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <p className="mb-2 text-xs font-medium text-muted-foreground">Pedidos nos {windowText(months)}</p>
          <div className="grid grid-cols-[2.75rem_repeat(5,minmax(0,1fr))] gap-1 sm:grid-cols-[4rem_repeat(5,minmax(0,1fr))] sm:gap-1.5" role="group" aria-label="Matriz de clientes por recência e pedidos">
            {F_ROWS.map((f) => (
              <div key={f} className="contents">
                <div className="flex items-center justify-end pr-1 text-right text-[10px] leading-tight text-muted-foreground tabular-nums sm:text-xs">
                  {frequencyShort(bounds.frequency, f)}
                </div>
                {R_COLS.map((r) => {
                  const cell = byKey.get(`${r}-${f}`) ?? { r, f, customers: 0, revenue: 0, segments: [] };
                  return (
                    <RFMMatrixCell
                      key={`${r}-${f}`}
                      cell={cell}
                      metric={metric}
                      max={max}
                      active={activeCell?.r === r && activeCell?.f === f}
                      bounds={bounds}
                      onSelect={handleSelect}
                    />
                  );
                })}
              </div>
            ))}
            <div aria-hidden />
            {R_COLS.map((r) => (
              <div key={r} className="pt-1 text-center text-[10px] leading-tight text-muted-foreground tabular-nums sm:text-xs">
                {recencyShort(bounds.recency, r)}
              </div>
            ))}
          </div>
          <p className="mt-1 text-center text-xs font-medium text-muted-foreground">
            Dias desde a última compra (mais recente à direita)
          </p>
        </div>

        <ul className="flex flex-wrap gap-x-4 gap-y-2 border-t pt-3" aria-label="Legenda das cores">
          {RFM_GROUPS.map((g) => {
            const s = GROUP_STYLE[g.key];
            const Icon = s.icon;
            return (
              <li key={g.key} className="flex items-center gap-1.5 text-xs">
                <span className={`h-3 w-3 rounded-sm ${s.solid}`} aria-hidden />
                <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                <span>{g.title}</span>
              </li>
            );
          })}
          <li className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="h-3 w-3 rounded-sm border border-dashed border-muted-foreground" aria-hidden />
            Sem clientes
          </li>
        </ul>

        {selected && (
          <RFMMatrixDetail
            integrationId={integrationId}
            cell={selected}
            bounds={bounds}
            months={months}
            onShowClients={() => onShowCellClients({ r: selected.r, f: selected.f })}
            onClear={() => onSelectCell(null)}
          />
        )}
      </CardContent>
    </Card>
  );
}
