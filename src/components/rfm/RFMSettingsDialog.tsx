import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Info, Loader2 } from 'lucide-react';
import type { RFMBounds, RFMOverview, RFMRecencyMode, RFMSettings } from '@/lib/rfm/types';
import { brl, int } from '@/lib/rfm/format';
import { DEFAULT_FREQUENCY, RECENCY_MODE_LABEL, RECENCY_PRESETS, boundsProblem } from '@/lib/rfm/rulers';
import { useSaveRFMSettings, type RFMSourceType } from '@/hooks/useRFMSettings';
import { RFMBoundsFields, type BoundsDraft } from './RFMBoundsFields';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  integrationId: string;
  sourceType: RFMSourceType;
  overview: RFMOverview;
}

const toDraft = (b: RFMBounds | null | undefined, fallback: RFMBounds): BoundsDraft => [...(b ?? fallback)] as BoundsDraft;
const MODES: RFMRecencyMode[] = ['auto', 'rapido', 'medio', 'longo', 'custom'];

/** Régua da matriz (só dono/admin). Salvar grava e recalcula; a troca de régua não conta como "subiu/caiu". */
export function RFMSettingsDialog({ open, onOpenChange, integrationId, sourceType, overview }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto overscroll-contain">
        {open && (
          <SettingsForm integrationId={integrationId} sourceType={sourceType} overview={overview} onDone={() => onOpenChange(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function SettingsForm({ integrationId, sourceType, overview, onDone }: Omit<Props, 'open' | 'onOpenChange'> & { onDone: () => void }) {
  const s = overview.settings;
  const eff = overview.effective?.bounds;
  const save = useSaveRFMSettings(integrationId, sourceType);

  const [months, setMonths] = useState<RFMSettings['window_months']>(s.window_months);
  const [rMode, setRMode] = useState<RFMRecencyMode>(s.recency_mode);
  const [rCustom, setRCustom] = useState<BoundsDraft>(toDraft(s.recency_custom ?? eff?.recency, RECENCY_PRESETS.medio));
  const [fOn, setFOn] = useState(!!s.frequency_custom);
  const [fCustom, setFCustom] = useState<BoundsDraft>(toDraft(s.frequency_custom ?? eff?.frequency, DEFAULT_FREQUENCY));
  const [mMode, setMMode] = useState<'auto' | 'custom'>(s.monetary_mode);
  const [mCustom, setMCustom] = useState<BoundsDraft>(toDraft(s.monetary_custom ?? eff?.monetary, [100, 150, 250, 400]));

  const windowDays = Math.round(months * 30.44);
  const rProblem = rMode === 'custom' ? boundsProblem(rCustom, { min: 1, max: windowDays }) : null;
  const fProblem = fOn ? boundsProblem(fCustom, { min: 2, max: 1000 }) : null;
  const mProblem = mMode === 'custom' ? boundsProblem(mCustom, { min: 1 }) : null;
  const invalid = !!(rProblem || fProblem || mProblem);

  const autoInfo = overview.effective?.recency_source === 'auto' && eff
    ? `Hoje a régua automática dá ${eff.recency.map((d) => int(d)).join(' / ')} dias.`
    : 'A loja ainda tem poucas segundas compras para medir o ciclo: enquanto isso, usa a régua de giro médio.';
  const rPreview: number[] | null =
    rMode === 'custom' ? (rProblem ? null : (rCustom as number[]))
    : rMode === 'auto' ? (overview.effective?.recency_source === 'auto' && eff ? eff.recency : RECENCY_PRESETS.medio)
    : RECENCY_PRESETS[rMode];

  const submit = () => {
    if (invalid) return;
    const next: RFMSettings = {
      window_months: months,
      recency_mode: rMode,
      recency_custom: rMode === 'custom' ? (rCustom as RFMBounds) : null,
      frequency_custom: fOn ? (fCustom as RFMBounds) : null,
      monetary_mode: mMode,
      monetary_custom: mMode === 'custom' ? (mCustom as RFMBounds) : null,
    };
    save.mutate(next, { onSuccess: onDone });
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>Ajustar a régua da matriz</DialogTitle>
        <DialogDescription>Define como cada cliente ganha as notas de 1 a 5. Na dúvida, deixe no automático.</DialogDescription>
      </DialogHeader>

      <div className="space-y-6">
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Janela de análise</legend>
          <p className="text-xs text-muted-foreground">Pedidos e gasto contam só dentro dela. 24 meses é o recomendado; 12 só para quem compra com muita frequência.</p>
          <RadioGroup value={String(months)} onValueChange={(v) => setMonths(Number(v) as RFMSettings['window_months'])} className="flex flex-wrap gap-4">
            {[12, 24, 36].map((m) => (
              <div key={m} className="flex items-center gap-2">
                <RadioGroupItem value={String(m)} id={`rfm-w-${m}`} />
                <Label htmlFor={`rfm-w-${m}`} className="font-normal">{m} meses</Label>
              </div>
            ))}
          </RadioGroup>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Recência (dias desde a última compra)</legend>
          <Select value={rMode} onValueChange={(v) => setRMode(v as RFMRecencyMode)}>
            <SelectTrigger aria-label="Tipo de régua de recência"><SelectValue /></SelectTrigger>
            <SelectContent>
              {MODES.map((m) => <SelectItem key={m} value={m}>{RECENCY_MODE_LABEL[m]}</SelectItem>)}
            </SelectContent>
          </Select>
          {rMode === 'auto' && <p className="text-xs text-muted-foreground">Pelo tempo que os clientes da loja levam para a 2ª compra. {autoInfo}</p>}
          {rMode === 'custom' && (
            <RFMBoundsFields value={rCustom} onChange={setRCustom} unit="dias" problem={rProblem}
              labels={['Nota 5 até', 'Nota 4 até', 'Nota 3 até', 'Nota 2 até']} />
          )}
          {rPreview && (
            <p className="text-xs text-muted-foreground">
              Nota 5 = comprou nos últimos {int(rPreview[0])} dias; nota 4 = até {int(rPreview[1])}; nota 3 = até {int(rPreview[2])};
              nota 2 = até {int(rPreview[3])}; nota 1 = mais de {int(rPreview[3])} dias.
            </p>
          )}
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Frequência (pedidos na janela)</legend>
          <div className="flex items-center gap-2">
            <Switch id="rfm-f-custom" checked={fOn} onCheckedChange={setFOn} />
            <Label htmlFor="rfm-f-custom" className="font-normal">Personalizar</Label>
          </div>
          {fOn ? (
            <RFMBoundsFields value={fCustom} onChange={setFCustom} unit="pedidos" problem={fProblem}
              labels={['Nota 2 a partir de', 'Nota 3 a partir de', 'Nota 4 a partir de', 'Nota 5 a partir de']} />
          ) : (
            <p className="text-xs text-muted-foreground">Padrão: 1 pedido = nota 1, 2 = nota 2, 3 = nota 3, 4 = nota 4, 5 ou mais = nota 5.</p>
          )}
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">Valor (R$ gastos na janela)</legend>
          <RadioGroup value={mMode} onValueChange={(v) => setMMode(v as 'auto' | 'custom')} className="flex flex-wrap gap-4">
            <div className="flex items-center gap-2">
              <RadioGroupItem value="auto" id="rfm-m-auto" />
              <Label htmlFor="rfm-m-auto" className="font-normal">Automático</Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem value="custom" id="rfm-m-custom" />
              <Label htmlFor="rfm-m-custom" className="font-normal">Personalizado</Label>
            </div>
          </RadioGroup>
          {mMode === 'auto' ? (
            <p className="text-xs text-muted-foreground">
              Divide os clientes em 5 partes iguais pelo gasto.
              {eff && ` Hoje: nota 5 a partir de ${brl(eff.monetary[3])}.`}
            </p>
          ) : (
            <RFMBoundsFields value={mCustom} onChange={setMCustom} unit="R$" problem={mProblem}
              labels={['Nota 2 a partir de', 'Nota 3 a partir de', 'Nota 4 a partir de', 'Nota 5 a partir de']} />
          )}
        </fieldset>

        <div role="note" className="flex gap-2 rounded-md border bg-muted/40 p-3 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>
            Ao salvar, a matriz é recalculada na hora. Quem mudar de segmento por causa da régua nova não conta como
            “subiu” ou “caiu”, e o gráfico de evolução marca o dia da troca.
          </p>
        </div>
      </div>

      <DialogFooter className="gap-2 sm:gap-0">
        <Button variant="outline" onClick={onDone} disabled={save.isPending}>Cancelar</Button>
        <Button onClick={submit} disabled={invalid || save.isPending} className="gap-2">
          {save.isPending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
          {save.isPending ? 'Salvando e recalculando…' : 'Salvar e recalcular'}
        </Button>
      </DialogFooter>
    </>
  );
}
