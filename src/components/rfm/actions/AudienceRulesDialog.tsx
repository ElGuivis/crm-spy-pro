import { useId, useState } from 'react';
import { ChevronDown, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { RFMAudienceRules, RFMGroupKey } from '@/lib/rfm/types';
import { RFM_GROUPS } from '@/lib/rfm/segments';
import { useRFMQuickAudience } from '@/hooks/useRFMQuickAudience';
import { SegmentChecklist } from './SegmentChecklist';
import { describeRules } from './audienceRulesText';
import { channelHintForRules } from './rfmActionsLib';

type Base = 'active' | 'historic' | 'all';
const EMPTY_NUMBERS = { r_min: '', f_min: '', m_min: '', min_revenue: '', min_orders: '', min_aov: '' };
type NumberKey = keyof typeof EMPTY_NUMBERS;

const NUMBER_FIELDS: Array<{ key: NumberKey; label: string; hint: string }> = [
  { key: 'r_min', label: 'Nota de recência mínima', hint: '1 a 5' },
  { key: 'f_min', label: 'Nota de frequência mínima', hint: '1 a 5' },
  { key: 'm_min', label: 'Nota de valor mínima', hint: '1 a 5' },
  { key: 'min_revenue', label: 'Gastou pelo menos (R$)', hint: 'total da vida' },
  { key: 'min_orders', label: 'Pedidos, pelo menos', hint: 'total da vida' },
  { key: 'min_aov', label: 'Ticket médio mínimo (R$)', hint: 'valor por pedido' },
];

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  integrationId: string;
  allSegments: string[];
}

export function AudienceRulesDialog({ open, onOpenChange, integrationId, allSegments }: Props) {
  const ids = useId();
  const { ensureAudience, isPending } = useRFMQuickAudience(integrationId);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [base, setBase] = useState<Base>('active');
  const [group, setGroup] = useState<RFMGroupKey | ''>('');
  const [segments, setSegments] = useState<string[]>([]);
  const [numbers, setNumbers] = useState(EMPTY_NUMBERS);

  const rules: RFMAudienceRules = {};
  if (base !== 'all') rules.in_window = base === 'active';
  if (base !== 'historic') {
    if (group) rules.priority_group = group;
    if (segments.length === 1) rules.segment_name = segments[0];
    if (segments.length > 1) rules.segment_names = segments;
  }
  for (const f of NUMBER_FIELDS) {
    const n = Number(numbers[f.key].replace(',', '.'));
    if (numbers[f.key].trim() !== '' && Number.isFinite(n) && n >= 0) rules[f.key] = n;
  }
  const emailOnly = channelHintForRules(rules) === 'email';

  const reset = () => {
    setName(''); setDescription(''); setBase('active'); setGroup(''); setSegments([]); setNumbers(EMPTY_NUMBERS);
  };
  const close = (o: boolean) => { if (!o) reset(); onOpenChange(o); };

  const submit = async () => {
    if (!name.trim()) return;
    try {
      await ensureAudience({ label: name.trim(), name: name.trim(), description, rules });
      close(false);
    } catch {
      // aviso já mostrado; o formulário fica aberto para ajustar
    }
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Novo público</DialogTitle>
          <DialogDescription>Lista de clientes que se atualiza sozinha todo dia. Use em campanhas de WhatsApp ou de e-mail.</DialogDescription>
        </DialogHeader>

        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <div className="space-y-1.5">
            <Label htmlFor={`${ids}-name`}>Nome</Label>
            <Input id={`${ids}-name`} required autoComplete="off" placeholder="Ex.: Campeões para o lançamento" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${ids}-desc`}>Descrição <span className="font-normal text-muted-foreground">(opcional)</span></Label>
            <Input id={`${ids}-desc`} autoComplete="off" value={description} onChange={(e) => setDescription(e.target.value)} />
          </div>

          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Quem entra</legend>
            <RadioGroup value={base} onValueChange={(v) => setBase(v as Base)} className="gap-2">
              {([
                ['active', 'Quem comprou dentro da janela da Matriz', 'A base ativa: os grupos e segmentos da matriz.'],
                ['historic', 'Base histórica', 'Sem compra há muito tempo. Só e-mail.'],
                ['all', 'Todos', 'As duas juntas.'],
              ] as const).map(([value, title, hint]) => (
                <div key={value} className="flex items-start gap-2">
                  <RadioGroupItem id={`${ids}-${value}`} value={value} className="mt-0.5" />
                  <Label htmlFor={`${ids}-${value}`} className="cursor-pointer font-normal leading-snug">
                    {title}<span className="block text-xs text-muted-foreground">{hint}</span>
                  </Label>
                </div>
              ))}
            </RadioGroup>
          </fieldset>

          {base !== 'historic' && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor={`${ids}-group`}>Grupo <span className="font-normal text-muted-foreground">(opcional)</span></Label>
                <Select value={group || '__all__'} onValueChange={(v) => { setGroup(v === '__all__' ? '' : (v as RFMGroupKey)); setSegments([]); }}>
                  <SelectTrigger id={`${ids}-group`}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">Qualquer grupo</SelectItem>
                    {RFM_GROUPS.map((g) => <SelectItem key={g.key} value={g.key}>{g.title}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <SegmentChecklist group={group} allSegments={allSegments} value={segments} onChange={setSegments} />
            </>
          )}

          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" size="sm" className="group -ml-2 gap-1">
                Mais filtros
                <ChevronDown className="transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none" aria-hidden />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="grid grid-cols-1 gap-3 pt-2 sm:grid-cols-2">
              {NUMBER_FIELDS.map((f) => (
                <div key={f.key} className="space-y-1">
                  <Label htmlFor={`${ids}-${f.key}`} className="text-xs">{f.label}</Label>
                  <Input
                    id={`${ids}-${f.key}`} inputMode="decimal" autoComplete="off" placeholder={f.hint}
                    value={numbers[f.key]} onChange={(e) => setNumbers((prev) => ({ ...prev, [f.key]: e.target.value }))}
                  />
                </div>
              ))}
            </CollapsibleContent>
          </Collapsible>

          <div className="rounded-lg bg-muted/50 p-3 text-sm" aria-live="polite">
            <p className="text-xs text-muted-foreground">Este público vai ter</p>
            <p>{describeRules(rules).join('; ')}.</p>
            {emailOnly && <p className="mt-1 text-xs text-muted-foreground">Só para e-mail: WhatsApp aqui arrisca o número da loja.</p>}
          </div>

          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => close(false)}>Cancelar</Button>
            <Button type="submit" disabled={!name.trim() || isPending}>
              {isPending && <Loader2 className="animate-spin" aria-hidden />}
              {isPending ? 'Criando…' : 'Criar público'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
