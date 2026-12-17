import { useState } from 'react';
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { Loader2, Mail, MessageCircle, Plus, RefreshCw, Target, Trash2, Users } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useRFMAudiences, type RFMAudience } from '@/hooks/useRFMAudiences';
import { AudienceRulesDialog } from './actions/AudienceRulesDialog';
import { describeRules } from './actions/audienceRulesText';
import { campaignUrl, channelHintForRules } from './actions/rfmActionsLib';

interface RFMAudienceBuilderProps {
  integrationId: string;
  allSegments: string[];
}

/** Públicos salvos da loja (listas que se atualizam sozinhas) com atalhos para campanha. */
export function RFMAudienceBuilder({ integrationId, allSegments }: RFMAudienceBuilderProps) {
  const { audiences, isLoading, deleteAudience, isDeleting, recalculateAudience, recalculatingId } = useRFMAudiences(integrationId);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [toDelete, setToDelete] = useState<RFMAudience | null>(null);

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-3">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-lg">
            <Target className="h-5 w-5" aria-hidden />
            Públicos salvos
          </CardTitle>
          <CardDescription>Listas de clientes que se atualizam sozinhas todo dia, prontas para campanhas.</CardDescription>
        </div>
        <Button size="sm" className="shrink-0 gap-1.5" onClick={() => setDialogOpen(true)}>
          <Plus aria-hidden />
          Novo público
        </Button>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />Carregando públicos…
          </div>
        ) : audiences.length === 0 ? (
          <div className="py-8 text-center">
            <Target className="mx-auto mb-3 h-10 w-10 text-muted-foreground" aria-hidden />
            <p className="text-sm font-medium">Nenhum público salvo ainda</p>
            <p className="mx-auto mt-1 max-w-[46ch] text-xs text-muted-foreground">
              Use “Criar público” em um grupo ou segmento da matriz, ou monte o seu em “Novo público”.
            </p>
          </div>
        ) : (
          <ul className="space-y-3">
            {audiences.map((aud) => {
              const whatsapp = channelHintForRules(aud.rules) !== 'email';
              const busy = recalculatingId === aud.id;
              return (
                <li key={aud.id} className="flex flex-col gap-3 rounded-lg border bg-card p-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 max-w-full truncate text-sm font-medium">{aud.name}</p>
                      <Badge variant="secondary" className="gap-1 text-xs">
                        <Users className="h-3 w-3" aria-hidden />
                        {aud.member_count.toLocaleString('pt-BR')}
                        <span className="sr-only">clientes</span>
                      </Badge>
                      {!aud.is_active && <Badge variant="outline" className="text-xs">Pausado</Badge>}
                    </div>
                    {aud.description && <p className="mt-0.5 truncate text-xs text-muted-foreground">{aud.description}</p>}
                    <p className="mt-1 text-xs text-muted-foreground">{describeRules(aud.rules).join('; ')}</p>
                    {aud.last_calculated_at && (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        Atualizado em {format(new Date(aud.last_calculated_at), "dd/MM 'às' HH:mm", { locale: ptBR })}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {whatsapp && (
                      <Button asChild size="sm" variant="outline">
                        <Link to={campaignUrl('whatsapp', aud.id)} aria-label={`Campanha no WhatsApp para ${aud.name}`}><MessageCircle aria-hidden />WhatsApp</Link>
                      </Button>
                    )}
                    <Button asChild size="sm" variant="outline">
                      <Link to={campaignUrl('email', aud.id)} aria-label={`Campanha por E-mail para ${aud.name}`}><Mail aria-hidden />E-mail</Link>
                    </Button>
                    <Button
                      variant="ghost" size="icon" className="h-9 w-9" disabled={busy}
                      onClick={() => recalculateAudience(aud)} aria-label={`Atualizar agora ${aud.name}`} title="Atualizar agora"
                    >
                      {busy ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
                    </Button>
                    <Button
                      variant="ghost" size="icon" className="h-9 w-9 text-destructive hover:text-destructive"
                      onClick={() => setToDelete(aud)} aria-label={`Excluir ${aud.name}`} title="Excluir"
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>

      <AudienceRulesDialog open={dialogOpen} onOpenChange={setDialogOpen} integrationId={integrationId} allSegments={allSegments} />

      <AlertDialog open={!!toDelete} onOpenChange={(o) => { if (!o) setToDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Excluir o público “{toDelete?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Ele some das telas de campanha. Disparos de WhatsApp já criados não mudam, mas uma campanha de e-mail
              ainda não enviada com este público fica sem destinatários.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={isDeleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { if (toDelete) deleteAudience(toDelete.id); setToDelete(null); }}
            >
              Excluir público
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
