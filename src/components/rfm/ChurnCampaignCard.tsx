import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

/**
 * Antiga "Campanha Anti-Churn" (process_churn_campaigns, cron diário): montava todo dia um disparo de WhatsApp
 * para até 500 pessoas pela "chance de parar de comprar", sem janela (pegava quem não compra há anos), sem
 * limite por pessoa além de uma espera e com uma mensagem genérica. Isso contraria as regras da Matriz RFM
 * (base histórica só e-mail; grupo Reativar no máximo 2 toques) e arrisca o número da loja.
 * Por isso o cartão não liga mais nada: aponta para a Reativação de clientes e, se a antiga estiver ligada,
 * oferece desligar.
 */
export function ChurnCampaignCard() {
  const { tenantId } = useAuth();
  const queryClient = useQueryClient();
  const queryKey = ["churn-campaign-active", tenantId];

  const { data: activeIds = [] } = useQuery({
    queryKey,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("churn_campaign_configs").select("id").eq("tenant_id", tenantId ?? "").eq("is_active", true);
      if (error) throw error;
      return (data ?? []).map((c) => c.id);
    },
    enabled: !!tenantId,
  });

  const turnOff = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from("churn_campaign_configs").update({ is_active: false }).in("id", activeIds);
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Campanha Anti-Churn desligada");
      queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: ["churn-campaign-config", tenantId] });
    },
    onError: (e: Error) => toast.error("Não deu para desligar", { description: e.message }),
  });

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <RotateCcw className="h-4 w-4 text-primary" aria-hidden />
          Reativação automática
        </CardTitle>
        <CardDescription>Para trazer de volta, sozinho, quem parou de comprar.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {activeIds.length > 0 && (
          <div role="alert" className="space-y-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
            <p className="flex items-start gap-2 font-medium">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              A antiga campanha Anti-Churn está ligada.
            </p>
            <p className="text-xs">
              Ela manda WhatsApp todo dia para até 500 pessoas, inclusive quem não compra há anos. Isso arrisca o número
              da loja. Desligue e use a Reativação de clientes.
            </p>
            <Button size="sm" variant="outline" disabled={turnOff.isPending} onClick={() => turnOff.mutate()}>
              {turnOff.isPending && <Loader2 className="animate-spin" aria-hidden />}
              Desligar Anti-Churn
            </Button>
          </div>
        )}
        <p>
          Use a automação <strong>Reativação de clientes</strong>: cupom pessoal, no máximo 1 mensagem por dia para cada
          cliente, só em horário comercial e no ritmo seguro do número.
        </p>
        <p className="text-xs text-muted-foreground">
          Combina com os grupos Recuperar e Reativar da matriz. Só entra quem comprou depois que a automação foi ligada,
          então a base histórica fica de fora do WhatsApp.
        </p>
        <Button asChild size="sm" variant="outline">
          <Link to="/automations">Abrir Reativação de clientes</Link>
        </Button>
      </CardContent>
    </Card>
  );
}
