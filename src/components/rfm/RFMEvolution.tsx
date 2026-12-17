import { useMemo, useState } from 'react';
import { CartesianGrid, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Skeleton } from '@/components/ui/skeleton';
import type { RFMGroupKey } from '@/lib/rfm/types';
import { RFM_GROUPS, groupInfo } from '@/lib/rfm/segments';
import { fmtDay, fmtDayMonth, int } from '@/lib/rfm/format';
import { useRFMHistory } from '@/hooks/useRFMData';
import { GROUP_STYLE } from './groupStyles';

/** Cores das linhas (3 primeiras da paleta categórica validada; claro/escuro por variável CSS). */
const SERIES_VARS = ['var(--rfm-s1)', 'var(--rfm-s2)', 'var(--rfm-s3)'];
const PALETTE_CLASS =
  '[--rfm-s1:#257de0] [--rfm-s2:#f47230] [--rfm-s3:#00b894] dark:[--rfm-s1:#338ced] dark:[--rfm-s2:#e76624] dark:[--rfm-s3:#00a888]';

/** Dias mostrados no gráfico. */
const MAX_DAYS = 90;

/** Evolução dos segmentos de um grupo, com a marca do dia em que a régua mudou (salto que não é movimento real). */
export function RFMEvolution({ integrationId }: { integrationId: string }) {
  const [group, setGroup] = useState<RFMGroupKey>('proteger');
  const { data, isLoading, error } = useRFMHistory(integrationId);
  const segments = groupInfo(group).segments;

  const rows = useMemo(() => {
    const days = (data?.days ?? []).slice(-MAX_DAYS);
    return days.map((d) => {
      const row: Record<string, string | number> = { date: d.date };
      for (const s of segments) row[s] = d.segments[s] ?? 0;
      return row;
    });
  }, [data, segments]);

  const changes = (data?.ruleChanges ?? []).filter((d) => rows.some((r) => r.date === d));

  return (
    <div className={`space-y-3 ${PALETTE_CLASS}`}>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h3 className="font-medium">Evolução por segmento</h3>
        <ToggleGroup
          type="single"
          value={group}
          onValueChange={(v) => v && setGroup(v as RFMGroupKey)}
          variant="outline"
          size="sm"
          aria-label="Grupo mostrado no gráfico"
          className="flex-wrap justify-start"
        >
          {RFM_GROUPS.map((g) => (
            <ToggleGroupItem key={g.key} value={g.key} className="text-xs">
              {GROUP_STYLE[g.key].short}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      {isLoading ? (
        <Skeleton className="h-64 w-full" />
      ) : error ? (
        <p className="text-sm text-muted-foreground">Não foi possível carregar a evolução agora.</p>
      ) : rows.length < 2 ? (
        <p className="text-sm text-muted-foreground">
          O gráfico aparece depois de 2 cálculos em dias diferentes (o cálculo roda sozinho todo dia).
        </p>
      ) : (
        <>
          <div className="h-64 w-full" role="img" aria-label={`Clientes por segmento do grupo ${groupInfo(group).title} nos últimos ${rows.length} cálculos`}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} margin={{ top: 16, right: 12, bottom: 0, left: -8 }}>
                <CartesianGrid vertical={false} className="stroke-border" strokeDasharray="0" />
                <XAxis dataKey="date" tickFormatter={(v: string) => fmtDayMonth(v)} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} minTickGap={24} className="fill-muted-foreground" />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={44} tickFormatter={(v: number) => int(v)} />
                <Tooltip
                  labelFormatter={(v: string) => fmtDay(v)}
                  formatter={(v: number, name: string) => [int(v), name]}
                  contentStyle={{ borderRadius: 8, fontSize: 12 }}
                />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                {changes.map((d) => (
                  <ReferenceLine key={d} x={d} strokeDasharray="4 4" className="stroke-muted-foreground" label={{ value: 'régua mudou', position: 'insideTopRight', fontSize: 11 }} />
                ))}
                {segments.map((s, i) => (
                  <Line key={s} type="monotone" dataKey={s} name={s} stroke={SERIES_VARS[i]} strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
          <p className="text-xs text-muted-foreground">
            No dia em que a régua muda (por você ou por atualização do sistema), muitos clientes trocam de segmento de uma vez.
            Esse salto não é queda nem alta real: é a nova régua.
          </p>
        </>
      )}
    </div>
  );
}
