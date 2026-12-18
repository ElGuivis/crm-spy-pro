import { useCallback, useEffect, useRef, useState } from 'react';
import type { RFMGroupKey } from '@/lib/rfm/types';
import { RFM_SEGMENTS } from '@/lib/rfm/segments';
import { useRFMOverview } from '@/hooks/useRFMOverview';
import { useRFMRecalculate, type RFMSourceType } from '@/hooks/useRFMSettings';
import { EMPTY_CLIENT_FILTER, type RFMClientFilter } from '@/hooks/useRFMClients';
import { RFMNextSteps } from '@/components/rfm/actions/RFMNextSteps';
import { RFMAudienceBuilder } from './RFMAudienceBuilder';
import { RFMHeader } from './RFMHeader';
import { RFMHowToRead } from './RFMHowToRead';
import { RFMKpis, RFMSmallBaseNotice } from './RFMKpis';
import { RFMProfitSplit } from './RFMProfitSplit';
import { RFMMatrix } from './RFMMatrix';
import { RFMSegmentList } from './RFMSegmentList';
import { RFMMovement } from './RFMMovement';
import { RFMClientList } from './RFMClientList';
import { RFMAnalyses } from './RFMAnalyses';
import { RFMSettingsDialog } from './RFMSettingsDialog';
import { RFMEmptyBase, RFMLoadError, RFMLoading, RFMNoCalc } from './RFMStates';

interface RFMDashboardProps {
  integrationId: string;
  sourceType: RFMSourceType;
  integrationName: string;
}

const SEGMENT_NAMES = RFM_SEGMENTS.map((s) => s.name);

function scrollIntoViewSoon(el: HTMLElement | null) {
  if (!el) return;
  const reduce = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  requestAnimationFrame(() => el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }));
}

/**
 * Página da Matriz RFM (de cima para baixo): cabeçalho, como ler, aviso de base pequena, indicadores, lucro (só admin), o que fazer agora,
 * matriz, segmentos, movimento, lista de clientes, públicos salvos e análises extras.
 */
export function RFMDashboard({ integrationId, sourceType, integrationName }: RFMDashboardProps) {
  const { data: overview, isLoading, error, refetch } = useRFMOverview(integrationId);
  const { mutate: recalc, isPending: calculating } = useRFMRecalculate(integrationId, sourceType);
  const [filter, setFilter] = useState<RFMClientFilter>(EMPTY_CLIENT_FILTER);
  const [page, setPage] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const canCalc = overview?.can_edit === true; // só dono/admin calcula (o servidor também confere)
  const needsCalc = !isLoading && !error && !overview?.effective;

  // primeira visita (ou cálculo feito antes da régua nova): calcula sozinho, uma vez por sessão
  useEffect(() => {
    if (!needsCalc || !canCalc || calculating) return;
    const key = `rfm-auto-${integrationId}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
    } catch { /* sem sessionStorage: segue sem a trava */ }
    recalc({ silent: true });
  }, [needsCalc, canCalc, calculating, integrationId, recalc]);

  const changeFilter = useCallback((next: RFMClientFilter) => {
    setFilter(next);
    setPage(0);
  }, []);

  /** Filtra a lista (mantém a ordem escolhida) e rola até ela. */
  const showClients = useCallback((patch: Partial<RFMClientFilter>) => {
    setFilter((prev) => ({ ...EMPTY_CLIENT_FILTER, sort: prev.sort, ...patch }));
    setPage(0);
    scrollIntoViewSoon(listRef.current);
  }, []);

  const selectCell = useCallback((cell: { r: number; f: number } | null) => {
    setFilter((prev) => ({ ...EMPTY_CLIENT_FILTER, sort: prev.sort, cell }));
    setPage(0);
  }, []);

  const showGroup = useCallback((group: RFMGroupKey) => showClients({ group }), [showClients]);
  const showSegment = useCallback((segment: string) => showClients({ segment }), [showClients]);
  const showHistoric = useCallback(() => showClients({ base: 'historica' }), [showClients]);
  const showCell = useCallback((cell: { r: number; f: number }) => showClients({ cell }), [showClients]);

  const header = (
    <RFMHeader
      integrationName={integrationName}
      overview={overview}
      calculating={calculating}
      canRecalculate={canCalc}
      onRecalculate={() => recalc({})}
      onOpenSettings={() => setSettingsOpen(true)}
    />
  );

  let body: JSX.Element;
  if (isLoading) body = <RFMLoading />;
  else if (error) body = <RFMLoadError error={error} onRetry={() => void refetch()} />;
  else if (overview && overview.totals?.customers_all === 0) body = <RFMEmptyBase />;
  else if (!overview || !overview.effective) body = <RFMNoCalc calculating={calculating} canCalculate={canCalc} onCalculate={() => recalc({})} />;
  else {
    body = (
      <>
        <RFMHowToRead overview={overview} />
        <RFMSmallBaseNotice overview={overview} />
        <RFMKpis overview={overview} onShowHistoric={showHistoric} />
        <RFMProfitSplit overview={overview} />
        <RFMNextSteps integrationId={integrationId} overview={overview} onShowGroup={showGroup} onShowHistoric={showHistoric} />
        {overview.totals.customers_active > 0 && (
          <>
            <RFMMatrix
              integrationId={integrationId}
              overview={overview}
              activeCell={filter.cell}
              onSelectCell={selectCell}
              onShowCellClients={showCell}
            />
            <RFMSegmentList integrationId={integrationId} overview={overview} onShowSegment={showSegment} onShowGroup={showGroup} />
          </>
        )}
        <RFMMovement integrationId={integrationId} overview={overview} />
        <div ref={listRef} className="scroll-mt-4">
          <RFMClientList
            integrationId={integrationId}
            overview={overview}
            filter={filter}
            page={page}
            onFilterChange={changeFilter}
            onPageChange={setPage}
          />
        </div>
        <RFMAudienceBuilder integrationId={integrationId} allSegments={SEGMENT_NAMES} />
        <RFMAnalyses integrationId={integrationId} overview={overview} />
        {overview.can_edit && (
          <RFMSettingsDialog
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            integrationId={integrationId}
            sourceType={sourceType}
            overview={overview}
          />
        )}
      </>
    );
  }

  return (
    <div className="space-y-6 p-4 sm:p-6">
      {header}
      {body}
    </div>
  );
}
