import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { FIXED_COST_CATEGORIES, type FixedCost } from "@/lib/profit-types";
import { monthName, parseDecimal, toInputValue } from "@/lib/profit-format";
import { useProfitMutations } from "@/hooks/useProfitReport";

export interface FixedCostDraft { name: string; category: string; amount?: number; recurring?: boolean }

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  month: string;
  /** Custo existente (editar) ou rascunho (sugestão rápida / novo). */
  cost: FixedCost | FixedCostDraft | null;
}

const isExisting = (c: Props["cost"]): c is FixedCost => !!c && "id" in c;

function FixedCostForm({ month, cost, onDone }: { month: string; cost: Props["cost"]; onDone: () => void }) {
  const { saveFixedCost } = useProfitMutations();
  const existing = isExisting(cost) ? cost : null;
  const [name, setName] = useState(cost?.name ?? "");
  const [category, setCategory] = useState(cost?.category ?? "outros");
  const [amount, setAmount] = useState(toInputValue(cost?.amount ?? null));
  const [recurring, setRecurring] = useState(cost?.recurring ?? true);
  const [touched, setTouched] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);

  const value = parseDecimal(amount);
  const nameError = touched && !name.trim() ? "Dê um nome ao custo." : null;
  const amountError = touched && (value === null || Number.isNaN(value) || value < 0) ? "Informe um valor em reais, por exemplo 1500 ou 89,90." : null;
  const fromEarlierMonth = !!existing && existing.starts_on < month;
  const monthTitle = monthName(month);

  const submit = () => {
    setTouched(true);
    if (!name.trim()) { nameRef.current?.focus(); return; }
    if (value === null || Number.isNaN(value) || value < 0) { amountRef.current?.focus(); return; }
    saveFixedCost.mutate(
      { month, name: name.trim(), category, amount: value, recurring, id: existing?.id },
      { onSuccess: onDone },
    );
  };

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <div className="space-y-1.5">
        <Label htmlFor="fixed-cost-name">Nome</Label>
        <Input ref={nameRef} id="fixed-cost-name" name="fixed-cost-name" value={name} maxLength={80} autoComplete="off"
          onChange={(e) => setName(e.target.value)} placeholder="Ex.: Aluguel da loja…" aria-invalid={!!nameError}
          aria-describedby={nameError ? "fixed-cost-name-error" : undefined} />
        {nameError && <p id="fixed-cost-name-error" aria-live="polite" className="text-xs text-destructive">{nameError}</p>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="fixed-cost-category">Categoria</Label>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger id="fixed-cost-category"><SelectValue /></SelectTrigger>
            <SelectContent>
              {FIXED_COST_CATEGORIES.map((c) => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="fixed-cost-amount">Valor no mês (R$)</Label>
          <Input ref={amountRef} id="fixed-cost-amount" name="fixed-cost-amount" inputMode="decimal" autoComplete="off" value={amount}
            onChange={(e) => setAmount(e.target.value)} placeholder="0,00" aria-invalid={!!amountError}
            aria-describedby={amountError ? "fixed-cost-amount-error" : undefined} />
          {amountError && <p id="fixed-cost-amount-error" aria-live="polite" className="text-xs text-destructive">{amountError}</p>}
        </div>
      </div>
      <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
        <div>
          <Label htmlFor="fixed-cost-recurring">Repete todo mês</Label>
          <p className="text-xs text-muted-foreground">
            {recurring ? `Conta em ${monthTitle} e nos próximos meses.` : `Conta só em ${monthTitle}.`}
          </p>
        </div>
        <Switch id="fixed-cost-recurring" checked={recurring} onCheckedChange={setRecurring} />
      </div>
      {fromEarlierMonth && (
        <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
          O novo valor vale a partir de {monthTitle}; os meses anteriores não mudam.
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone}>Cancelar</Button>
        <Button type="submit" disabled={saveFixedCost.isPending}>
          {saveFixedCost.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
          Salvar custo
        </Button>
      </DialogFooter>
    </form>
  );
}

export function FixedCostDialog({ open, onOpenChange, month, cost }: Props) {
  const editing = isExisting(cost);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{editing ? "Editar custo fixo" : "Novo custo fixo"}</DialogTitle>
          <DialogDescription>Gastos da loja que não dependem de cada venda: aluguel, energia, sistemas, marketing…</DialogDescription>
        </DialogHeader>
        {open && <FixedCostForm month={month} cost={cost} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}
