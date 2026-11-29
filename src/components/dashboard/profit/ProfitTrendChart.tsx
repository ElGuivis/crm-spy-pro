import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { pctOf } from "@/lib/profit-metrics";
import { capitalizeFirst, formatBRL, formatBRLCompact, formatPct, monthLabel, monthShort } from "@/lib/profit-format";
import type { ProfitMonth } from "@/lib/profit-types";

interface Point { month: string; label: string; revenue: number; profit: number }
interface ShapeProps { x?: number; y?: number; width?: number; height?: number; fill?: string }

/** Barra com a ponta arredondada (4px) no lado do valor e reta na linha do zero, também para valores negativos. */
function DataEndBar({ x = 0, y = 0, width = 0, height = 0, fill }: ShapeProps) {
  const h = Math.abs(height);
  if (!h || !width) return <g />;
  const top = height < 0 ? y + height : y;
  const r = Math.min(4, width / 2, h);
  const right = x + width;
  const bottom = top + h;
  const d = height < 0
    ? `M${x},${top}H${right}V${bottom - r}Q${right},${bottom} ${right - r},${bottom}H${x + r}Q${x},${bottom} ${x},${bottom - r}Z`
    : `M${x},${bottom}V${top + r}Q${x},${top} ${x + r},${top}H${right - r}Q${right},${top} ${right},${top + r}V${bottom}Z`;
  return <path d={d} fill={fill} />;
}
const renderBar = (props: unknown) => <DataEndBar {...(props as ShapeProps)} />;

/** Rótulo só no lucro do mês escolhido (último): acima da barra, ou abaixo quando é prejuízo. */
function renderEndLabel(props: unknown, lastIndex: number) {
  const p = props as { index?: number; x?: number | string; y?: number | string; width?: number | string; value?: number | string };
  if (p.index !== lastIndex) return null;
  const value = Number(p.value ?? 0);
  const x = Number(p.x ?? 0) + Number(p.width ?? 0) / 2;
  const y = Number(p.y ?? 0) + (value < 0 ? 14 : -6);
  return (
    <text x={x} y={y} textAnchor="middle" fontSize={11} fontWeight={600} fill="hsl(var(--foreground))"
      stroke="hsl(var(--card))" strokeWidth={3} paintOrder="stroke" strokeLinejoin="round">
      {formatBRLCompact(value)}
    </text>
  );
}

interface TipProps { active?: boolean; payload?: Array<{ payload?: Point }> }
function TrendTooltip({ active, payload }: TipProps) {
  const p = active ? payload?.[0]?.payload : undefined;
  if (!p) return null;
  return (
    <div className="rounded-lg border bg-popover px-3 py-2 text-xs shadow-md">
      <p className="mb-1 font-medium text-foreground">{capitalizeFirst(monthLabel(p.month))}</p>
      <p className="flex items-center gap-2">
        <span aria-hidden className="h-0.5 w-3 rounded" style={{ backgroundColor: "var(--viz-muted)" }} />
        <span className="font-semibold tabular-nums text-foreground">{formatBRL(p.revenue)}</span>
        <span className="text-muted-foreground">faturamento</span>
      </p>
      <p className="flex items-center gap-2">
        <span aria-hidden className="h-0.5 w-3 rounded" style={{ backgroundColor: p.profit >= 0 ? "var(--viz-lucro)" : "var(--viz-loss)" }} />
        <span className="font-semibold tabular-nums text-foreground">{formatBRL(Math.abs(p.profit))}</span>
        <span className="text-muted-foreground">{p.profit >= 0 ? "lucro líquido" : "prejuízo"}</span>
      </p>
    </div>
  );
}

function LegendItem({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className="h-2.5 w-2.5 rounded-[3px]" style={{ backgroundColor: color }} />
      {label}
    </span>
  );
}

/** Faturamento (contexto, cinza) x lucro líquido (azul; vermelho e abaixo do zero quando é prejuízo), 6 meses. */
export function ProfitTrendChart({ months, className }: { months: ProfitMonth[]; className?: string }) {
  const [asTable, setAsTable] = useState(false);
  const data: Point[] = months.map((m) => ({ month: m.month, label: monthShort(m.month), revenue: m.revenue, profit: m.net_profit }));
  const hasLoss = data.some((d) => d.profit < 0);
  const last = data.length - 1;

  return (
    <Card className={className}>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">Últimos 6 meses</CardTitle>
        <Button variant="ghost" size="sm" className="h-7 text-xs" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
          {asTable ? "Ver gráfico" : "Ver tabela"}
        </Button>
      </CardHeader>
      <CardContent>
        {asTable ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th className="py-1 text-left font-medium">Mês</th>
                <th className="py-1 text-right font-medium">Faturamento</th>
                <th className="py-1 text-right font-medium">Lucro líquido</th>
                <th className="py-1 text-right font-medium">Margem</th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {months.map((m) => (
                <tr key={m.month} className="border-t">
                  <td className="py-1.5">{capitalizeFirst(monthLabel(m.month))}</td>
                  <td className="py-1.5 text-right">{formatBRL(m.revenue)}</td>
                  <td className={m.net_profit < 0 ? "py-1.5 text-right text-destructive" : "py-1.5 text-right"}>{formatBRL(m.net_profit)}</td>
                  <td className="py-1.5 text-right text-muted-foreground">{m.revenue > 0 ? formatPct(pctOf(m.net_profit, m.revenue)) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <>
            <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <LegendItem color="var(--viz-muted)" label="Faturamento" />
              <LegendItem color="var(--viz-lucro)" label="Lucro líquido" />
              {hasLoss && <LegendItem color="var(--viz-loss)" label="Prejuízo" />}
            </div>
            <ResponsiveContainer width="100%" height={230}>
              <BarChart data={data} margin={{ top: 18, right: 28, left: 0, bottom: 0 }} barGap={2} barCategoryGap="28%">
                <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
                <XAxis dataKey="label" tickLine={false} axisLine={{ stroke: "hsl(var(--border))" }} tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                <YAxis tickFormatter={(v: number) => formatBRLCompact(v)} tickLine={false} axisLine={false} width={68} tick={{ fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                {hasLoss && <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" strokeOpacity={0.5} />}
                <Tooltip content={<TrendTooltip />} cursor={{ fill: "hsl(var(--muted))", opacity: 0.5 }} />
                <Bar dataKey="revenue" name="Faturamento" fill="var(--viz-muted)" maxBarSize={20} shape={renderBar} isAnimationActive={false} />
                <Bar dataKey="profit" name="Lucro líquido" maxBarSize={20} shape={renderBar} isAnimationActive={false}>
                  {data.map((d) => <Cell key={d.month} fill={d.profit >= 0 ? "var(--viz-lucro)" : "var(--viz-loss)"} />)}
                  <LabelList dataKey="profit" content={(props: unknown) => renderEndLabel(props, last)} />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </>
        )}
      </CardContent>
    </Card>
  );
}
