import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, RefreshCw, Search, PackageCheck, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useToast } from '@/hooks/use-toast';
import { LabelsList } from '@/components/envios/labels/LabelsList';
import { PrintBar } from '@/components/envios/labels/PrintBar';
import { PrintResultDialog, type PrintResult } from '@/components/envios/labels/PrintResultDialog';
import { labelKey, markLabelsPrinted, useShippingLabels, type ReadyLabel } from '@/components/envios/labels/useShippingLabels';
import { buildLabelsPdf, labelsFileName, MAX_LABELS_PER_PRINT, type PrintProgress } from '@/components/envios/labels/printShippingLabels';

type View = 'todo' | 'printed' | 'all';

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function matches(l: ReadyLabel, q: string): boolean {
  if (!q) return true;
  return norm([l.orderNumber, l.recipient, l.city, l.trackingCode, l.service].filter(Boolean).join(' ')).includes(q);
}

export default function EtiquetasEnvio() {
  const { data, isLoading, isFetching, error, refetch } = useShippingLabels();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [view, setView] = useState<View>('todo');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [progress, setProgress] = useState<PrintProgress | null>(null);
  const [result, setResult] = useState<PrintResult | null>(null);
  const urlRef = useRef<string | null>(null);

  const labels = useMemo(() => data?.labels ?? [], [data]);
  const failedSources = (data?.sources ?? []).filter((s) => !s.ok);
  const cutSources = (data?.sources ?? []).filter((s) => s.ok && s.warning);
  const counts = useMemo(() => ({
    todo: labels.filter((l) => !l.printedAt).length,
    printed: labels.filter((l) => !!l.printedAt).length,
    all: labels.length,
  }), [labels]);
  const visible = useMemo(() => {
    const q = norm(search.trim());
    return labels.filter((l) => (view === 'all' || (view === 'printed' ? !!l.printedAt : !l.printedAt)) && matches(l, q));
  }, [labels, view, search]);

  const chosen = useMemo(() => labels.filter((l) => l.canPrint && selected.has(labelKey(l))), [labels, selected]);
  const daceOrders = chosen.filter((l) => l.needsDace).length;
  const sheets = chosen.length; // etiqueta e DACE na mesma folha

  // libera o PDF da memória ao sair da tela
  useEffect(() => () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); }, []);

  const toggle = useCallback((key: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(key); else next.delete(key);
      return next;
    });
  }, []);
  const toggleAll = useCallback((keys: string[], checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const k of keys) { if (checked) next.add(k); else next.delete(k); }
      return next;
    });
  }, []);

  const handlePrint = async () => {
    if (!chosen.length) return;
    if (chosen.length > MAX_LABELS_PER_PRINT) {
      toast({ title: `Escolha até ${MAX_LABELS_PER_PRINT} etiquetas por vez`, variant: 'destructive' });
      return;
    }
    // a aba nasce no clique (senão o navegador bloqueia) e recebe o PDF quando ficar pronto
    const win = window.open('', '_blank');
    if (win) { win.document.title = 'Preparando as etiquetas…'; win.document.body?.append('Preparando as etiquetas…'); }
    setProgress({ phase: 'download', done: 0, total: chosen.length });
    try {
      const out = await buildLabelsPdf(chosen, { onProgress: setProgress });
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      const url = out.blob ? URL.createObjectURL(out.blob) : null;
      urlRef.current = url;
      if (url && win) win.location.href = url; else win?.close();
      setResult({
        url, fileName: labelsFileName(), pages: out.pages, printedCount: out.printed.length,
        failed: out.failed, warnings: out.warnings, opened: !!(url && win),
      });
      if (out.printed.length) {
        setSelected((prev) => {
          const next = new Set(prev);
          for (const l of out.printed) next.delete(labelKey(l));
          return next;
        });
        // só a marca de "impressa": o arquivo já está pronto, mas sem a marca elas continuam em "Para imprimir"
        await markLabelsPrinted(out.printed).catch(() => toast({
          title: 'Arquivo pronto, mas não deu para marcar como impressas',
          description: 'Elas continuam em "Para imprimir". Confira antes de imprimir de novo.',
          variant: 'destructive',
        }));
        await queryClient.invalidateQueries({ queryKey: ['shipping-labels'] });
      }
    } catch (e) {
      win?.close();
      toast({ title: 'Não deu para montar as etiquetas', description: e instanceof Error ? e.message : String(e), variant: 'destructive' });
    } finally {
      setProgress(null);
    }
  };

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex items-start gap-3">
          <Button variant="ghost" size="icon" asChild className="mt-1">
            <Link to="/envios" aria-label="Voltar para Envios"><ArrowLeft className="h-5 w-5" /></Link>
          </Button>
          <div>
            <h1 className="text-3xl font-bold">Imprimir etiquetas</h1>
            <p className="max-w-[62ch] text-muted-foreground">
              Etiquetas pagas do Enviali e do Melhor Envio que ainda não foram postadas. Cada pedido sai numa folha 10×15:
              a etiqueta em cima e a DACE embaixo.
            </p>
          </div>
        </div>
        <Button variant="outline" onClick={() => refetch()} disabled={isFetching}>
          <RefreshCw className={`mr-2 h-4 w-4 ${isFetching ? 'animate-spin' : ''}`} />Atualizar
        </Button>
      </div>

      {failedSources.map((s) => (
        <Alert key={s.integrationId} variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription><b>{s.name}</b>: {s.error ?? 'não respondeu'}. As etiquetas dessa conta não aparecem até isso ser resolvido.</AlertDescription>
        </Alert>
      ))}
      {cutSources.map((s) => (
        <Alert key={s.integrationId}>
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription><b>{s.name}</b>: {s.warning}</AlertDescription>
        </Alert>
      ))}

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <ToggleGroup type="single" value={view} onValueChange={(v) => v && setView(v as View)} variant="outline" className="justify-start">
          <ToggleGroupItem value="todo">Para imprimir ({counts.todo})</ToggleGroupItem>
          <ToggleGroupItem value="printed">Já impressas ({counts.printed})</ToggleGroupItem>
          <ToggleGroupItem value="all">Todas ({counts.all})</ToggleGroupItem>
        </ToggleGroup>
        <div className="relative sm:w-72">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Pedido, cliente ou rastreio" className="pl-9" aria-label="Buscar etiqueta" />
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
      ) : error ? (
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertDescription>Não deu para buscar as etiquetas: {error instanceof Error ? error.message : String(error)}</AlertDescription>
        </Alert>
      ) : visible.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-6 py-14 text-center">
          <PackageCheck className="h-8 w-8 text-muted-foreground" />
          <p className="font-medium">
            {labels.length === 0 ? 'Nenhuma etiqueta esperando impressão' : search ? 'Nada encontrado com essa busca' : view === 'printed' ? 'Nenhuma etiqueta impressa ainda' : 'Tudo impresso'}
          </p>
          {labels.length === 0 && (
            <p className="max-w-[56ch] text-sm text-muted-foreground">
              Gere a etiqueta no Enviali (no pedido da Loja Integrada) ou no Melhor Envio. Ela aparece aqui até ser postada.
            </p>
          )}
        </div>
      ) : (
        <LabelsList labels={visible} selected={selected} onToggle={toggle} onToggleAll={toggleAll} disabled={progress !== null} />
      )}

      {chosen.length > 0 && (
        <PrintBar
          orders={chosen.length} sheets={sheets} daceOrders={daceOrders}
          onPrint={handlePrint} onClear={() => setSelected(new Set())} progress={progress}
        />
      )}

      <PrintResultDialog result={result} onClose={() => setResult(null)} />
    </div>
  );
}
