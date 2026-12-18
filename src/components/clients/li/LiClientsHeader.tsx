import { Button } from "@/components/ui/button";
import { ArrowLeft, RefreshCw, Zap, CheckCircle } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { SyncStatusBadge } from "@/components/common/SyncStatusBadge";
import { DeleteIntegrationDataButton } from "@/components/common/DeleteIntegrationDataButton";

interface Props {
  integrationId: string;
  integrationName?: string | null;
  syncStatus: { status: string; isActive: boolean };
  checkingNew: boolean;
  onSync: () => void;
  onCheckNew: () => void;
}

export function LiClientsHeader({ integrationId, integrationName, syncStatus, checkingNew, onSync, onCheckNew }: Props) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={() => navigate("/clients")} aria-label="Voltar">
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </Button>
        <div>
          <h1 className="text-2xl font-bold text-foreground">{integrationName || "Clientes"}</h1>
          <p className="text-muted-foreground">Gerencie os clientes desta loja</p>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <div className="col-span-2 sm:col-auto">
          <SyncStatusBadge integrationId={integrationId} syncType="customers" />
        </div>
        <Button variant="outline" onClick={onCheckNew} disabled={checkingNew || syncStatus.isActive}>
          <Zap className={`h-4 w-4 mr-2 ${checkingNew ? "animate-pulse" : ""}`} aria-hidden="true" />
          {checkingNew ? "Verificando…" : "Verificar novos"}
        </Button>
        <Button variant="outline" onClick={onSync} disabled={syncStatus.isActive || checkingNew}>
          {syncStatus.isActive ? <RefreshCw className="h-4 w-4 mr-2 animate-spin" aria-hidden="true" /> :
            syncStatus.status === "completed" ? <CheckCircle className="h-4 w-4 mr-2 text-emerald-600" aria-hidden="true" /> :
            <RefreshCw className="h-4 w-4 mr-2" aria-hidden="true" />}
          {syncStatus.isActive ? "Sincronizando…" : syncStatus.status === "completed" ? "Concluído" : "Sincronizar"}
        </Button>
        <DeleteIntegrationDataButton
          integrationId={integrationId}
          dataType="clientes"
          tablesToDelete={[{ table: "li_customers" }]}
          onDeleted={() => {
            queryClient.invalidateQueries({ queryKey: ["li-clients", integrationId] });
            queryClient.invalidateQueries({ queryKey: ["li-clients-count", integrationId] });
          }}
        />
      </div>
    </div>
  );
}
