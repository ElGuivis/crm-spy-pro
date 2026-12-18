import { Button } from "@/components/ui/button";
import { RefreshCw, Zap, ArrowLeft, CheckCircle, Download, FileText } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SyncStatusBadge } from "@/components/common/SyncStatusBadge";
import { DeleteIntegrationDataButton } from "@/components/common/DeleteIntegrationDataButton";

interface SyncStatus {
  isActive: boolean;
  status: string;
}

interface SalesHeaderProps {
  integrationId: string;
  integrationName: string;
  checkingNew: boolean;
  syncStatus: SyncStatus;
  isExporting: boolean;
  ordersCount: number;
  onBack: () => void;
  onCheckNewOrders: () => void;
  onSync: () => void;
  onExportCSV: () => void;
  onExportPDF: () => void;
  onDeleted: () => void;
}

export function SalesHeader({
  integrationId, integrationName, checkingNew, syncStatus,
  isExporting, ordersCount, onBack, onCheckNewOrders, onSync, onExportCSV, onExportPDF, onDeleted,
}: SalesHeaderProps) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" onClick={onBack} aria-label="Voltar">
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </Button>
        <div>
          <h1 className="text-2xl font-bold text-foreground">{integrationName || 'Vendas'}</h1>
          <p className="text-muted-foreground">Gerencie os pedidos desta loja</p>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <div className="col-span-2 sm:col-auto">
          <SyncStatusBadge integrationId={integrationId} syncType="orders" />
        </div>
        <Button variant="outline" onClick={onCheckNewOrders} disabled={checkingNew || syncStatus.isActive}>
          <Zap className={`h-4 w-4 mr-2 ${checkingNew ? 'animate-pulse' : ''}`} aria-hidden="true" />
          {checkingNew ? 'Verificando…' : 'Verificar novos'}
        </Button>
        <Button variant="outline" onClick={onSync} disabled={syncStatus.isActive || checkingNew}>
          {syncStatus.isActive ? (
            <RefreshCw className="h-4 w-4 mr-2 animate-spin" aria-hidden="true" />
          ) : syncStatus.status === 'completed' ? (
            <CheckCircle className="h-4 w-4 mr-2 text-emerald-600" aria-hidden="true" />
          ) : (
            <RefreshCw className="h-4 w-4 mr-2" aria-hidden="true" />
          )}
          {syncStatus.isActive ? 'Sincronizando…' : syncStatus.status === 'completed' ? 'Concluído' : 'Sincronizar'}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" disabled={isExporting || ordersCount === 0}>
              <Download className="h-4 w-4 mr-2" aria-hidden="true" />
              Exportar
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={onExportCSV}>
              <FileText className="h-4 w-4 mr-2" aria-hidden="true" />
              Exportar CSV
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onExportPDF}>
              <FileText className="h-4 w-4 mr-2" aria-hidden="true" />
              Exportar PDF
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DeleteIntegrationDataButton
          integrationId={integrationId}
          dataType="pedidos"
          tablesToDelete={[{ table: 'li_orders', itemsTable: 'li_order_items', itemsForeignKey: 'order_id' }]}
          onDeleted={onDeleted}
        />
      </div>
    </div>
  );
}
