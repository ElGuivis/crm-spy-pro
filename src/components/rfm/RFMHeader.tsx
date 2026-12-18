import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Loader2, RefreshCw, SlidersHorizontal } from 'lucide-react';
import type { RFMOverview } from '@/lib/rfm/types';
import { fmtUpdatedAt, windowText } from '@/lib/rfm/format';
import { recencySourceText } from '@/lib/rfm/rulers';

interface RFMHeaderProps {
  integrationName: string;
  overview: RFMOverview | null | undefined;
  calculating: boolean;
  /** Só dono/admin; os outros veem o último cálculo. */
  canRecalculate: boolean;
  onRecalculate: () => void;
  onOpenSettings: () => void;
}

/** Título, loja, quando foi atualizado, a régua em uso e os botões de régua/recálculo. */
export function RFMHeader({ integrationName, overview, calculating, canRecalculate, onRecalculate, onOpenSettings }: RFMHeaderProps) {
  const updated = overview?.effective?.computed_at ?? overview?.computed_at ?? overview?.reference_date ?? null;
  const hasCalc = !!overview?.effective;

  return (
    <header className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="min-w-0 space-y-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">Matriz RFM</h1>
          <p className="text-sm text-muted-foreground">{integrationName || 'Loja'}</p>
          {updated && <p className="text-xs text-muted-foreground">Atualizado em {fmtUpdatedAt(updated)}</p>}
          {!canRecalculate && overview && (
            <p className="text-xs text-muted-foreground">Você vê o último cálculo. A matriz se atualiza sozinha todo dia de madrugada.</p>
          )}
        </div>
        {hasCalc && overview && (
          <div className="flex flex-wrap gap-2" aria-label="Régua usada no cálculo">
            <Badge variant="secondary" className="font-normal">
              Janela: {windowText(overview.settings.window_months)}
            </Badge>
            <Badge variant="secondary" className="font-normal">
              Régua: {recencySourceText(overview.effective, overview.settings)}
            </Badge>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {overview?.can_edit && (
          <Button variant="outline" onClick={onOpenSettings} className="gap-2">
            <SlidersHorizontal className="h-4 w-4" aria-hidden />
            Ajustar régua
          </Button>
        )}
        {canRecalculate && (
          <Button onClick={onRecalculate} disabled={calculating} variant={hasCalc ? 'outline' : 'default'} className="gap-2">
            {calculating ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <RefreshCw className="h-4 w-4" aria-hidden />}
            {calculating ? 'Calculando…' : 'Recalcular agora'}
          </Button>
        )}
      </div>
    </header>
  );
}
