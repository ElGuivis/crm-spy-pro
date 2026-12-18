import { useEffect, useRef, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Search, X } from 'lucide-react';
import type { RFMBounds, RFMGroupKey } from '@/lib/rfm/types';
import { RFM_GROUPS, RFM_SEGMENTS } from '@/lib/rfm/segments';
import { frequencyRange, recencyRange } from '@/lib/rfm/rulers';
import { EMPTY_CLIENT_FILTER, SORT_LABEL, type RFMClientBase, type RFMClientFilter, type RFMClientSort } from '@/hooks/useRFMClients';

interface RFMClientFiltersProps {
  filter: RFMClientFilter;
  onChange: (next: RFMClientFilter) => void;
  bounds: { recency: RFMBounds; frequency: RFMBounds } | null;
  months: number;
  /** Mostra a ordem "Mais lucro na janela" (só dono/admin veem o lucro). */
  showProfit: boolean;
}

const ALL = 'all';

/** Filtros da lista (base, grupo, segmento, quadrado da matriz, busca e ordem). A busca espera a pessoa parar de digitar. */
export function RFMClientFilters({ filter, onChange, bounds, months, showProfit }: RFMClientFiltersProps) {
  const [text, setText] = useState(filter.search);
  const sent = useRef(filter.search);

  // busca trocada por fora (ex.: "Limpar filtros"): o campo acompanha; a que este campo enviou não volta para cá
  useEffect(() => {
    if (filter.search === sent.current) return;
    sent.current = filter.search;
    setText(filter.search);
  }, [filter.search]);

  useEffect(() => {
    if (text === filter.search) return;
    const t = setTimeout(() => {
      sent.current = text;
      onChange({ ...filter, search: text });
    }, 350);
    return () => clearTimeout(t);
  }, [text, filter, onChange]);

  const historic = filter.base === 'historica';
  const sorts = (Object.keys(SORT_LABEL) as RFMClientSort[]).filter((k) => showProfit || k !== 'profit');
  const sortValue = sorts.includes(filter.sort) ? filter.sort : EMPTY_CLIENT_FILTER.sort;
  const segments = RFM_SEGMENTS.filter((s) => !filter.group || s.group === filter.group);
  const dirty = filter.group || filter.segment || filter.cell || filter.search || filter.base !== 'ativa';

  const setBase = (base: RFMClientBase) =>
    onChange(base === 'historica' ? { ...filter, base, group: null, segment: null, cell: null } : { ...filter, base });

  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Buscar por nome, e-mail, telefone ou CPF…"
          name="rfm-busca"
          autoComplete="off"
          spellCheck={false}
          aria-label="Buscar cliente"
          className="pl-9"
        />
      </div>

      <div className="grid grid-cols-1 gap-2 min-[480px]:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-1">
          <Label htmlFor="rfm-f-base" className="text-xs text-muted-foreground">Clientes</Label>
          <Select value={filter.base} onValueChange={(v) => setBase(v as RFMClientBase)}>
            <SelectTrigger id="rfm-f-base"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="ativa">Ativos ({months} meses)</SelectItem>
              <SelectItem value="historica">Base histórica</SelectItem>
              <SelectItem value="todas">Todos</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="rfm-f-group" className="text-xs text-muted-foreground">Grupo</Label>
          <Select
            value={filter.group ?? ALL}
            disabled={historic}
            onValueChange={(v) => onChange({ ...filter, base: 'ativa', group: v === ALL ? null : (v as RFMGroupKey), segment: null })}
          >
            <SelectTrigger id="rfm-f-group"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Todos os grupos</SelectItem>
              {RFM_GROUPS.map((g) => <SelectItem key={g.key} value={g.key}>{g.title}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="rfm-f-seg" className="text-xs text-muted-foreground">Segmento</Label>
          <Select
            value={filter.segment ?? ALL}
            disabled={historic}
            onValueChange={(v) => onChange({ ...filter, base: 'ativa', segment: v === ALL ? null : v })}
          >
            <SelectTrigger id="rfm-f-seg"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Todos os segmentos</SelectItem>
              {segments.map((s) => <SelectItem key={s.name} value={s.name}>{s.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="rfm-f-sort" className="text-xs text-muted-foreground">Ordem</Label>
          <Select value={sortValue} onValueChange={(v) => onChange({ ...filter, sort: v as RFMClientSort })}>
            <SelectTrigger id="rfm-f-sort"><SelectValue /></SelectTrigger>
            <SelectContent>
              {sorts.map((k) => <SelectItem key={k} value={k}>{SORT_LABEL[k]}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      {(filter.cell || dirty) && (
        <div className="flex flex-wrap items-center gap-2">
          {filter.cell && bounds && (
            <span className="inline-flex items-center gap-1 rounded-full border bg-muted/50 py-0.5 pl-3 pr-1 text-xs">
              Quadrado: última compra há {recencyRange(bounds.recency, filter.cell.r)}, {frequencyRange(bounds.frequency, filter.cell.f)}
              <Button variant="ghost" size="icon" className="h-6 w-6" onClick={() => onChange({ ...filter, cell: null })} aria-label="Tirar o filtro do quadrado">
                <X className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </span>
          )}
          {dirty && (
            <Button variant="ghost" size="sm" onClick={() => onChange({ ...EMPTY_CLIENT_FILTER, sort: filter.sort })}>
              Limpar filtros
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
