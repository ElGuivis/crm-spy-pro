import { BellRing, Loader2, MessageSquare, Send, ShoppingBag, Smartphone } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { usePushSubscription, type PushTestOutcome } from "@/hooks/usePushSubscription";

function testMessage(outcome: PushTestOutcome): { ok: boolean; text: string } {
  switch (outcome.kind) {
    case "delivered":
      return { ok: true, text: `Teste enviado para ${outcome.devices} aparelho(s). A notificação aparece em alguns segundos.` };
    case "no-device":
      return { ok: false, text: "Nenhum aparelho ativo nesta conta. Toque em Ativar neste aparelho primeiro." };
    case "failed":
      return { ok: false, text: `O serviço de notificações recusou o envio (${outcome.detail}).` };
    default:
      return { ok: false, text: "O teste ainda está na fila. Se não chegar em 1 minuto, toque em Enviar teste de novo." };
  }
}

const Hint = ({ children }: { children: React.ReactNode }) => (
  <div className="rounded-md bg-muted/60 p-3 text-xs leading-relaxed text-muted-foreground">{children}</div>
);

/** Notificações no celular (Web Push): venda confirmada e cliente esperando atendimento, com o app fechado. */
export function PushNotificationsCard() {
  const push = usePushSubscription();
  const status = push.status;
  const active = status?.active === true;

  const onTest = async () => {
    try {
      const { ok, text } = testMessage(await push.sendTest());
      if (ok) toast.success(text);
      else toast.warning(text);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Não foi possível enviar o teste.");
    }
  };

  return (
    <section className="space-y-4 rounded-lg border border-border p-4" aria-labelledby="push-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted">
            <Smartphone className="h-5 w-5 text-primary" aria-hidden="true" />
          </div>
          <div>
            <h3 id="push-title" className="text-sm font-medium">Notificações no celular</h3>
            <p className="text-xs text-muted-foreground">
              Vendas confirmadas e clientes esperando atendimento, mesmo com o app fechado.
            </p>
          </div>
        </div>
        {active && (
          <Badge variant="outline" className="gap-1 border-primary/30 text-primary">
            <BellRing className="h-3 w-3" aria-hidden="true" />
            Ativo neste aparelho
          </Badge>
        )}
      </div>

      {push.support === "needs-install" && (
        <Hint>
          <p className="mb-1 font-medium text-foreground">No iPhone, abra o SpyPro pelo ícone da Tela de Início:</p>
          <ol className="list-decimal space-y-0.5 pl-4">
            <li>No Safari, toque em Compartilhar (o quadrado com a seta para cima).</li>
            <li>Toque em “Adicionar à Tela de Início” e confirme.</li>
            <li>Abra o SpyPro pelo ícone novo e volte nesta tela para ativar.</li>
          </ol>
          <p className="mt-1">Se você já tinha um atalho do SpyPro, apague o antigo e crie de novo.</p>
        </Hint>
      )}

      {push.support === "unsupported" && (
        <Hint>
          Este navegador não recebe notificações. No iPhone é preciso o iOS 16.4 ou mais novo, com o SpyPro aberto pelo
          ícone da Tela de Início.
        </Hint>
      )}

      {push.support === "supported" && push.permission === "denied" && !active && (
        <Hint>
          As notificações do SpyPro estão bloqueadas neste aparelho. No iPhone: Ajustes → Notificações → SpyPro →
          Permitir Notificações. No computador: clique no cadeado ao lado do endereço do site → Notificações → Permitir.
        </Hint>
      )}

      {push.support === "supported" && !active && (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={push.enable} disabled={!push.ready || push.enabling || push.loading} className="gap-2">
            {push.enabling ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <BellRing className="h-4 w-4" aria-hidden="true" />}
            Ativar neste aparelho
          </Button>
          <span className="text-xs text-muted-foreground">O aparelho vai pedir sua permissão.</span>
        </div>
      )}
      {push.enableError && !active && (
        <p className="text-xs text-destructive" role="alert">{push.enableError.message}</p>
      )}

      {active && status && (
        <>
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
              <div className="flex items-center gap-3">
                <ShoppingBag className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                <div>
                  <Label htmlFor="push-sales" className="text-sm font-medium">Vendas confirmadas</Label>
                  <p className="text-xs text-muted-foreground">Pedido pago na Loja Integrada ou novo pedido no Bling.</p>
                </div>
              </div>
              <Switch
                id="push-sales"
                checked={status.notifySales}
                disabled={push.savingPrefs}
                onCheckedChange={(v) => push.setPrefs({ sales: v })}
              />
            </div>
            <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
              <div className="flex items-center gap-3">
                <MessageSquare className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                <div>
                  <Label htmlFor="push-attendance" className="text-sm font-medium">Atendimento</Label>
                  <p className="text-xs text-muted-foreground">Cliente pediu atendente e mensagens de conversas com atendente.</p>
                </div>
              </div>
              <Switch
                id="push-attendance"
                checked={status.notifyAttendance}
                disabled={push.savingPrefs}
                onCheckedChange={(v) => push.setPrefs({ attendance: v })}
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={onTest} disabled={push.testing} className="gap-2">
              {push.testing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
              Enviar teste
            </Button>
            <Button variant="ghost" size="sm" onClick={() => push.disable()} disabled={push.disabling}>
              Desativar neste aparelho
            </Button>
          </div>

          {status.lastError && <p className="text-xs text-destructive">Último erro: {status.lastError}</p>}
          <p className="text-xs text-muted-foreground">
            {status.devices === 1 ? "1 aparelho recebe" : `${status.devices} aparelhos recebem`} as notificações desta conta.
            Usa outra conta (outra loja)? Entre nela neste aparelho e ative aqui também.
          </p>
        </>
      )}
    </section>
  );
}
