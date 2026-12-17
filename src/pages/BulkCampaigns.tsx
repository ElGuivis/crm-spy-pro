import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Send, Plus, Loader2, Coins, Archive } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useTokens } from "@/contexts/TokenContext";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { CampaignStatsBar } from "@/components/bulk-campaigns/CampaignStatsBar";
import { CampaignCard } from "@/components/bulk-campaigns/CampaignCard";
import { CampaignDetailsDialog } from "@/components/bulk-campaigns/CampaignDetailsDialog";
import { CreateCampaignDialog } from "@/components/bulk-campaigns/CreateCampaignDialog";
import { EditCampaignMessageDialog } from "@/components/bulk-campaigns/EditCampaignMessageDialog";
import { ABTestBulkDialog } from "@/components/bulk-campaigns/ABTestBulkDialog";
import { useBulkCampaigns } from "@/hooks/useBulkCampaigns";
import type { Campaign } from "@/components/bulk-campaigns/types";
import { RFM_AUDIENCE_PARAM } from "@/components/rfm/actions/rfmActionsLib";

const BulkCampaignsPage = () => {
  const { balance } = useTokens();
  const [createOpen, setCreateOpen] = useState(false);
  const [editCampaign, setEditCampaign] = useState<Campaign | null>(null);
  const [abTestCampaign, setAbTestCampaign] = useState<Campaign | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  // ?rfmAudience=<id> (botões da Matriz RFM): abre a criação já com o público escolhido e limpa a URL
  const [searchParams, setSearchParams] = useSearchParams();
  const rfmParam = searchParams.get(RFM_AUDIENCE_PARAM);
  const [presetRfmAudience, setPresetRfmAudience] = useState<string | undefined>();
  useEffect(() => {
    if (!rfmParam) return;
    setPresetRfmAudience(rfmParam);
    setCreateOpen(true);
    setSearchParams((prev) => { const next = new URLSearchParams(prev); next.delete(RFM_AUDIENCE_PARAM); return next; }, { replace: true });
  }, [rfmParam, setSearchParams]);
  const {
    campaigns, integrations, loading,
    loadCampaigns, loadIntegrations,
    startCampaign, pauseCampaign, retryFailed, deleteCampaign, unarchiveCampaign,
    viewDetails,
    detailsCampaign, setDetailsCampaign,
    detailsContacts, detailsLoading,
    deleteId, setDeleteId,
  } = useBulkCampaigns();

  const archivedCount = campaigns.filter((c) => c.status === "archived").length;
  const listed = campaigns.filter((c) => (c.status === "archived") === showArchived);

  useEffect(() => {
    loadCampaigns();
    loadIntegrations();
  }, [loadCampaigns, loadIntegrations]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Disparos em Massa</h1>
          <p className="text-muted-foreground">Envie mensagens em massa via WhatsApp</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary/10 border border-primary/20">
            <Coins className="h-4 w-4 text-primary" />
            <span className="text-sm font-semibold text-primary">{balance.toLocaleString("pt-BR")} tokens</span>
          </div>
          <Button onClick={() => setCreateOpen(true)} className="gap-2">
            <Plus className="h-4 w-4" />
            Nova Campanha
          </Button>
        </div>
      </div>

      <CampaignStatsBar campaigns={campaigns} />

      {(archivedCount > 0 || showArchived) && (
        <div className="flex justify-end">
          <Button variant="ghost" size="sm" className="gap-2" onClick={() => setShowArchived((v) => !v)}>
            <Archive className="h-4 w-4" />
            {showArchived ? "Voltar às campanhas" : `Arquivadas (${archivedCount})`}
          </Button>
        </div>
      )}

      {/* Campaign List */}
      {loading ? (
        <div className="flex items-center justify-center py-16">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      ) : showArchived && listed.length === 0 ? (
        <p className="py-16 text-center text-muted-foreground">Nenhuma campanha arquivada.</p>
      ) : campaigns.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10 mb-4">
            <Send className="h-8 w-8 text-primary" />
          </div>
          <h3 className="text-lg font-semibold text-foreground mb-1">Nenhuma campanha criada</h3>
          <p className="text-muted-foreground mb-4">Crie sua primeira campanha de disparo em massa</p>
          <Button onClick={() => setCreateOpen(true)} className="gap-2">
            <Plus className="h-4 w-4" />
            Criar Campanha
          </Button>
        </div>
      ) : (
        <div className="space-y-3">
          {listed.map((campaign) => (
            <CampaignCard
              key={campaign.id}
              campaign={campaign}
              onStart={startCampaign}
              onPause={pauseCampaign}
              onView={viewDetails}
              onDelete={setDeleteId}
              onUnarchive={unarchiveCampaign}
              onEdit={setEditCampaign}
              onRetryFailed={retryFailed}
              onCreateABTest={setAbTestCampaign}
            />
          ))}
        </div>
      )}

      <CreateCampaignDialog
        open={createOpen}
        onOpenChange={(o) => { setCreateOpen(o); if (!o) setPresetRfmAudience(undefined); }}
        integrations={integrations}
        onCreated={loadCampaigns}
        initialRfmAudienceId={presetRfmAudience}
      />

      <CampaignDetailsDialog
        campaign={detailsCampaign}
        contacts={detailsContacts}
        loading={detailsLoading}
        onClose={() => setDetailsCampaign(null)}
      />

      <EditCampaignMessageDialog
        campaign={editCampaign}
        integrations={integrations}
        onClose={() => setEditCampaign(null)}
        onSaved={loadCampaigns}
      />

      {abTestCampaign && (
        <ABTestBulkDialog
          campaign={abTestCampaign}
          open={!!abTestCampaign}
          onOpenChange={(o) => { if (!o) setAbTestCampaign(null); }}
          onCreated={loadCampaigns}
        />
      )}

      {/* Delete Dialog */}
      <AlertDialog open={!!deleteId} onOpenChange={(open) => { if (!open) setDeleteId(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Arquivar campanha?</AlertDialogTitle>
            <AlertDialogDescription>
              A campanha sai da lista e não envia mais nada. Os contatos e resultados (quem recebeu, respondeu ou pediu para sair) continuam guardados em Arquivadas.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction onClick={deleteCampaign}>
              Arquivar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

export default BulkCampaignsPage;
