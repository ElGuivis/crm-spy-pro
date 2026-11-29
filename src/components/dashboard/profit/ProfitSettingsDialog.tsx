import { useRef, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ProfitReport } from "@/lib/profit-types";
import { useProfitMutations } from "@/hooks/useProfitReport";
import {
  feeErrors, generalErrors, initFeeDrafts, initGeneralDraft, initShipDrafts, shipError, toFeeInput, toSettingsInput,
  toShipInput, type FeeDraft, type GeneralDraft, type ShipDraft,
} from "./profit-drafts";
import { DecimalField } from "./DecimalField";
import { PaymentFeesEditor } from "./PaymentFeesEditor";
import { ShippingCostsEditor } from "./ShippingCostsEditor";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  report: ProfitReport;
}

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        <p className="text-xs text-muted-foreground">{description}</p>
      </div>
      {children}
    </section>
  );
}

function SettingsForm({ report, onDone }: { report: ProfitReport; onDone: () => void }) {
  const { saveSettings } = useProfitMutations();
  const [general, setGeneral] = useState<GeneralDraft>(() => initGeneralDraft(report.settings));
  const [fees, setFees] = useState<FeeDraft[]>(() => initFeeDrafts(report.payment_methods));
  const [ships, setShips] = useState<ShipDraft[]>(() => initShipDrafts(report.shipping_methods));
  const formRef = useRef<HTMLFormElement>(null);

  const gErrors = generalErrors(general);
  const invalid = Object.keys(gErrors).length > 0
    || fees.some((f) => Object.keys(feeErrors(f)).length > 0)
    || ships.some((s) => !!shipError(s));

  const setG = (key: keyof GeneralDraft) => (v: string) => setGeneral((g) => ({ ...g, [key]: v }));
  const patchFee = (i: number, patch: Partial<FeeDraft>) => setFees((list) => list.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const patchShip = (i: number, patch: Partial<ShipDraft>) => setShips((list) => list.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  const save = () => {
    if (invalid) {
      formRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    saveSettings.mutate(
      { settings: toSettingsInput(general), fees: fees.map(toFeeInput), shipping: ships.map(toShipInput) },
      { onSuccess: onDone },
    );
  };

  return (
    <form ref={formRef} className="flex min-h-0 flex-1 flex-col" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain px-6 pb-6 pt-2">
        <Section title="Em toda venda" description="Valores aplicados a cada pedido do mês.">
          <div className="grid gap-4 sm:grid-cols-2">
            <DecimalField compact={false} id="profit-tax" label="Impostos sobre o faturamento (%)" value={general.tax}
              error={gErrors.tax} onChange={setG("tax")} hint="Ex.: alíquota do Simples Nacional. Deixe vazio se for MEI com DAS fixo (lance nos custos fixos)." />
            <DecimalField compact={false} id="profit-packaging" label="Embalagem por pedido (R$)" value={general.packaging}
              error={gErrors.packaging} onChange={setG("packaging")} hint="Caixa, saco, etiqueta, brinde. Deixe vazio se já lança as embalagens nos custos fixos." />
            <DecimalField compact={false} id="profit-platform" label="Comissão da plataforma (%)" value={general.platform}
              error={gErrors.platform} onChange={setG("platform")} hint="A Loja Integrada não cobra comissão por venda; vale só para pedidos da loja virtual." />
            <DecimalField compact={false} id="profit-free-shipping" label="Custo médio do frete grátis (R$)" value={general.freeShipping}
              error={gErrors.freeShipping} onChange={setG("freeShipping")} hint="Usado quando o cliente não pagou frete e não há etiqueta do Melhor Envio." />
          </div>
        </Section>

        <Section
          title="Taxas por forma de pagamento"
          description="A API da Loja Integrada não informa a taxa de cada venda: copie as taxas da Pagali do painel da Loja Integrada (forma de pagamento Pagali). O sistema aplica a taxa em cada pedido conforme a forma de pagamento e as parcelas. O % por parcela vale quando a loja paga o parcelamento sem juros; quando o cliente paga os juros, não entra."
        >
          <PaymentFeesEditor drafts={fees} onChange={patchFee} />
        </Section>

        <Section
          title="Frete por forma de envio"
          description="Quando o pedido tem etiqueta do Melhor Envio, vale o custo real dela. Sem etiqueta, vale o custo por envio informado aqui; campo vazio = a loja paga o mesmo valor cobrado do cliente."
        >
          <ShippingCostsEditor drafts={ships} onChange={patchShip} />
        </Section>
      </div>

      <DialogFooter className="gap-2 border-t px-6 py-4">
        {invalid && <p aria-live="polite" className="mr-auto self-center text-xs text-destructive">Corrija os campos marcados para salvar.</p>}
        <Button type="button" variant="outline" onClick={onDone}>Cancelar</Button>
        <Button type="submit" disabled={saveSettings.isPending}>
          {saveSettings.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
          Salvar taxas e custos
        </Button>
      </DialogFooter>
    </form>
  );
}

/** "Taxas e custos por venda": impostos, embalagem, comissão, frete grátis, taxa de cada forma de pagamento e frete. */
export function ProfitSettingsDialog({ open, onOpenChange, report }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] flex-col gap-0 p-0 sm:max-w-3xl">
        <DialogHeader className="px-6 pb-2 pt-6">
          <DialogTitle>Taxas e custos por venda</DialogTitle>
          <DialogDescription>O que sai de cada pedido além do custo do produto. Vale para todos os meses.</DialogDescription>
        </DialogHeader>
        {open && <SettingsForm report={report} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}
