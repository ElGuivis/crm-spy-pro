import { useState } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { categoryLabel, type FixedCost } from "@/lib/profit-types";
import { formatBRL, monthName } from "@/lib/profit-format";
import { useProfitMutations } from "@/hooks/useProfitReport";
import { FixedCostDialog, type FixedCostDraft } from "./FixedCostDialog";

const SUGGESTIONS: FixedCostDraft[] = [
  { name: "Aluguel", category: "aluguel" },
  { name: "Energia", category: "energia" },
  { name: "Internet", category: "internet" },
  { name: "Plano da Loja Integrada", category: "plano_loja" },
  { name: "CRM", category: "sistemas" },
  { name: "Marketing e anúncios", category: "marketing" },
  { name: "Contador", category: "contador" },
  { name: "Salários", category: "pessoal" },
];

/** Custos que não dependem de cada venda (aluguel, energia, internet, plano, CRM, marketing...), mês a mês. */
export function FixedCostsCard({ month, costs }: { month: string; costs: FixedCost[] }) {
  const { removeFixedCost } = useProfitMutations();
  const [editing, setEditing] = useState<FixedCost | FixedCostDraft | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [removing, setRemoving] = useState<FixedCost | null>(null);
  const total = costs.reduce((s, c) => s + c.amount, 0);
  const title = monthName(month);
  const removingStartsHere = !!removing && removing.starts_on >= month;

  const openDialog = (cost: FixedCost | FixedCostDraft | null) => { setEditing(cost); setDialogOpen(true); };
  const confirmRemove = () => {
    if (!removing) return;
    removeFixedCost.mutate({ id: removing.id, month }, { onSettled: () => setRemoving(null) });
  };

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">Custos fixos de {title}</CardTitle>
        <Button size="sm" variant="outline" className="h-8 gap-1" onClick={() => openDialog(null)}>
          <Plus className="h-4 w-4" aria-hidden />
          Adicionar custo
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {costs.length === 0 ? (
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Sem custos fixos, o lucro aparece maior do que é. Comece pelos de todo mês:
            </p>
            <div className="flex flex-wrap gap-2">
              {SUGGESTIONS.map((s) => (
                <Button key={s.name} size="sm" variant="secondary" className="h-8 gap-1 rounded-full" onClick={() => openDialog(s)}>
                  <Plus className="h-3.5 w-3.5" aria-hidden />
                  {s.name}
                </Button>
              ))}
            </div>
          </div>
        ) : (
          <ul className="divide-y">
            {costs.map((c) => (
              <li key={c.id} className="flex items-center gap-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground">{c.name}</p>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>{categoryLabel(c.category)}</span>
                    <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">
                      {c.recurring ? "todo mês" : "só este mês"}
                    </Badge>
                  </div>
                </div>
                <span className="text-sm font-medium tabular-nums text-foreground">{formatBRL(c.amount)}</span>
                <div className="flex">
                  <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Editar ${c.name}`} onClick={() => openDialog(c)}>
                    <Pencil className="h-4 w-4" aria-hidden />
                  </Button>
                  <Button size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground hover:text-destructive"
                    aria-label={`Remover ${c.name}`} onClick={() => setRemoving(c)}>
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </Button>
                </div>
              </li>
            ))}
            <li className="flex items-center justify-between pt-2 text-sm font-semibold">
              <span>Total do mês</span>
              <span className="tabular-nums">{formatBRL(total)}</span>
            </li>
          </ul>
        )}
      </CardContent>

      <FixedCostDialog open={dialogOpen} onOpenChange={setDialogOpen} month={month} cost={editing} />

      <AlertDialog open={!!removing} onOpenChange={(o) => { if (!o) setRemoving(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {removingStartsHere ? `Apagar “${removing?.name}”?` : `Tirar “${removing?.name}” a partir de ${title}?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {removingStartsHere
                ? "O custo começou neste mês e será apagado."
                : `Ele deixa de contar a partir de ${title}. Os meses anteriores continuam com ele.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={confirmRemove} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {removingStartsHere ? "Apagar custo" : `Tirar a partir de ${title}`}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
