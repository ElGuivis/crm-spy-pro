import { useState, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { parseContactsFile } from "@/lib/contacts-import";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Users, UserCheck, UserX, Loader2, AlertCircle, Filter, List, Layers, TrendingUp, FileSpreadsheet, Newspaper } from "lucide-react";
import { useAudienceEstimate, AudienceReference } from "@/hooks/useAudienceEstimate";
import { useCrmSegments } from "@/hooks/useCrmSegments";
import { useTags } from "@/hooks/useTags";
import { useAllRFMAudiences } from "@/hooks/useAllRFMAudiences";
import { cn } from "@/lib/utils";

export type AudienceType = "all" | "segment" | "filters" | "manual" | "rfm" | "newsletter";

interface AudienceSelectorProps {
  value: {
    type: AudienceType;
    reference: AudienceReference;
  };
  onChange: (value: { type: AudienceType; reference: AudienceReference }) => void;
  className?: string;
}

export function AudienceSelector({ value, onChange, className }: AudienceSelectorProps) {
  const { segments, isLoading: loadingSegments } = useCrmSegments();
  const { tags } = useTags();
  const { data: rfmAudiences, isLoading: loadingRfmAudiences } = useAllRFMAudiences();

  // Local state for filters
  const [selectedSegmentId, setSelectedSegmentId] = useState<string>(value.reference?.segment_id || "");
  const [selectedRfmAudienceId, setSelectedRfmAudienceId] = useState<string>(value.reference?.rfm_audience_id || "");
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>(value.reference?.filters?.tag_ids || []);
  const [nameContains, setNameContains] = useState(value.reference?.filters?.name_contains || "");
  const [emailContains, setEmailContains] = useState(value.reference?.filters?.email_contains || "");
  const [manualEmails, setManualEmails] = useState<string>(value.reference?.emails?.join("\n") || "");
  const [manualNames, setManualNames] = useState<Record<string, string>>(value.reference?.names ?? {});
  const [newsletterDays, setNewsletterDays] = useState<number>(value.reference?.days ?? 30);
  const fileInput = useRef<HTMLInputElement>(null);

  // Build reference object based on type
  const audienceReference = useMemo((): AudienceReference => {
    switch (value.type) {
      case "segment":
        return { segment_id: selectedSegmentId };
      case "rfm":
        return { rfm_audience_id: selectedRfmAudienceId };
      case "newsletter":
        return { days: newsletterDays };
      case "filters":
        return {
          filters: {
            tag_ids: selectedTagIds.length > 0 ? selectedTagIds : undefined,
            name_contains: nameContains || undefined,
            email_contains: emailContains || undefined,
          },
        };
      case "manual": {
        const emails = manualEmails
          .split(/[\n,;]/)
          .map((e) => e.trim().toLowerCase())
          .filter((e) => e && e.includes("@"));
        const names = Object.fromEntries(emails.filter((e) => manualNames[e]).map((e) => [e, manualNames[e]]));
        return Object.keys(names).length ? { emails, names } : { emails };
      }
      case "all":
      default:
        return {};
    }
  }, [value.type, selectedSegmentId, selectedRfmAudienceId, selectedTagIds, nameContains, emailContains, manualEmails, manualNames, newsletterDays]);

  // Estimate audience
  const { data: estimate, isLoading: loadingEstimate, error: estimateError } = useAudienceEstimate(
    value.type,
    audienceReference,
    value.type !== "manual" || manualEmails.trim().length > 0
  );

  // Sync changes back to parent - use JSON comparison to prevent loops
  const referenceJson = JSON.stringify(audienceReference);
  useEffect(() => {
    const currentRef = JSON.stringify(value.reference || {});
    // Only update if reference actually changed (prevents infinite loops)
    if (referenceJson !== currentRef) {
      onChange({ type: value.type, reference: audienceReference });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [referenceJson, value.type]);

  // Público RFM escolhido de fora (link da Matriz RFM): acompanha sem esperar a tela remontar
  const externalRfmAudienceId = value.type === "rfm" ? value.reference?.rfm_audience_id : undefined;
  useEffect(() => {
    if (externalRfmAudienceId) setSelectedRfmAudienceId(externalRfmAudienceId);
  }, [externalRfmAudienceId]);

  const handleTypeChange = (newType: AudienceType) => {
    onChange({ type: newType, reference: {} });
    // Reset local state
    setSelectedSegmentId("");
    setSelectedRfmAudienceId("");
    setSelectedTagIds([]);
    setNameContains("");
    setEmailContains("");
    setManualEmails("");
    setManualNames({});
  };

  // Planilha (CSV/TXT): junta os e-mails encontrados à lista, sem repetir, e guarda os nomes quando houver coluna de nome
  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const current = manualEmails.split(/[\n,;]/).map((x) => x.trim().toLowerCase()).filter((x) => x.includes("@"));
      const result = parseContactsFile(await file.text(), current);
      if (result.contacts.length === 0) {
        toast.error("Nenhum e-mail novo encontrado na planilha. Salve como CSV e confira se há uma coluna de e-mail.");
        return;
      }
      setManualEmails([...current, ...result.contacts.map((c) => c.email)].join("\n"));
      setManualNames((prev) => ({ ...prev, ...Object.fromEntries(result.contacts.filter((c) => c.name).map((c) => [c.email, c.name as string])) }));
      const extras = [result.duplicates ? `${result.duplicates} repetido(s)` : "", result.invalid ? `${result.invalid} inválido(s)` : ""].filter(Boolean).join(", ");
      toast.success(`${result.contacts.length} e-mail(s) importado(s)${extras ? ` (ignorados: ${extras})` : ""}`);
    } catch {
      toast.error("Não foi possível ler a planilha. Use um arquivo .csv ou .txt.");
    }
  };

  const modeOptions = [
    { value: "all", label: "Todos os contatos", icon: Users },
    { value: "segment", label: "Segmento salvo", icon: Layers },
    { value: "rfm", label: "Audiência RFM", icon: TrendingUp },
    { value: "filters", label: "Filtros customizados", icon: Filter },
    { value: "manual", label: "Lista manual", icon: List },
    { value: "newsletter", label: "Novos inscritos da newsletter", icon: Newspaper },
  ];

  return (
    <Card className={cn("border-dashed", className)}>
      <CardContent className="pt-4 space-y-4">
        {/* Mode selector */}
        <div className="space-y-2">
          <Label>Tipo de Audiência</Label>
          <Select value={value.type} onValueChange={(v) => handleTypeChange(v as AudienceType)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {modeOptions.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  <div className="flex items-center gap-2">
                    <opt.icon className="h-4 w-4" />
                    {opt.label}
                  </div>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Segment selector */}
        {value.type === "segment" && (
          <div className="space-y-2">
            <Label>Segmento</Label>
            {loadingSegments ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Carregando segmentos...
              </div>
            ) : segments.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nenhum segmento cadastrado. Crie segmentos no CRM Avançado.
              </p>
            ) : (
              <Select value={selectedSegmentId} onValueChange={setSelectedSegmentId}>
                <SelectTrigger>
                  <SelectValue placeholder="Selecione um segmento" />
                </SelectTrigger>
                <SelectContent>
                  {segments.map((seg) => (
                    <SelectItem key={seg.id} value={seg.id}>
                      {seg.name} ({seg.contact_count} contatos)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
        )}

        {/* Novos inscritos da newsletter da loja */}
        {value.type === "newsletter" && (
          <div className="space-y-2">
            <Label>Inscreveram-se nos últimos</Label>
            <Select value={String(newsletterDays)} onValueChange={(v) => setNewsletterDays(Number(v))}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {[7, 15, 30, 60, 90, 180].map((d) => <SelectItem key={d} value={String(d)}>{d} dias</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Só quem entrou na newsletter da loja depois da conexão e continua inscrito. Os inscritos antigos ficam só como histórico e nunca entram aqui.
            </p>
          </div>
        )}

        {/* RFM Audience selector */}
        {value.type === "rfm" && (
          <div className="space-y-2">
            <Label>Audiência RFM</Label>
            {loadingRfmAudiences ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Carregando audiências...
              </div>
            ) : !rfmAudiences || rfmAudiences.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nenhuma audiência RFM cadastrada. Crie audiências na Matriz RFM.
              </p>
            ) : (
              <Select value={selectedRfmAudienceId} onValueChange={setSelectedRfmAudienceId}>
                <SelectTrigger>
                  <SelectValue placeholder="Selecione uma audiência RFM" />
                </SelectTrigger>
                <SelectContent>
                  {rfmAudiences.map((aud) => (
                    <SelectItem key={aud.id} value={aud.id}>
                      <div className="flex flex-col">
                        <span>{aud.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {aud.member_count} membros • {aud.integration_name}
                        </span>
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {selectedRfmAudienceId && rfmAudiences && (
              <p className="text-xs text-muted-foreground">
                {rfmAudiences.find(a => a.id === selectedRfmAudienceId)?.description || "Sem descrição"}
              </p>
            )}
          </div>
        )}

        {/* Custom filters */}
        {value.type === "filters" && (
          <div className="space-y-3">
            <div className="space-y-2">
              <Label>Tags</Label>
              <Select
                value={selectedTagIds[0] || "__none__"}
                onValueChange={(v) => setSelectedTagIds(v === "__none__" ? [] : v ? [v] : [])}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Filtrar por tag (opcional)" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Todas as tags</SelectItem>
                  {tags?.map((tag) => (
                    <SelectItem key={tag.id} value={tag.id}>
                      {tag.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>Nome contém</Label>
                <Input
                  placeholder="Ex: João"
                  value={nameContains}
                  onChange={(e) => setNameContains(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label>E-mail contém</Label>
                <Input
                  placeholder="Ex: @gmail.com"
                  value={emailContains}
                  onChange={(e) => setEmailContains(e.target.value)}
                />
              </div>
            </div>
          </div>
        )}

        {/* Manual email list */}
        {value.type === "manual" && (
          <div className="space-y-2">
            <Label>Lista de E-mails</Label>
            <Textarea
              placeholder="Digite os e-mails (um por linha, ou separados por vírgula)"
              value={manualEmails}
              onChange={(e) => setManualEmails(e.target.value)}
              rows={5}
              className="font-mono text-sm"
            />
            <div className="flex flex-wrap items-center gap-2">
              <input ref={fileInput} type="file" accept=".csv,.txt,text/csv,text/plain" className="hidden" onChange={handleImportFile} />
              <Button type="button" variant="outline" size="sm" className="gap-2" onClick={() => fileInput.current?.click()}>
                <FileSpreadsheet className="h-4 w-4" />Importar planilha (CSV)
              </Button>
              <span className="text-xs text-muted-foreground">Excel: Arquivo → Salvar como → CSV. Pode ter coluna de nome.</span>
            </div>
            <p className="text-xs text-muted-foreground">
              {manualEmails.split(/[\n,;]/).filter((e) => e.trim() && e.includes("@")).length} e-mails detectados
            </p>
          </div>
        )}

        {/* Estimate display */}
        <div className="pt-2 border-t">
          {loadingEstimate ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Calculando audiência...
            </div>
          ) : estimateError ? (
            <div className="flex items-center gap-2 text-sm text-destructive">
              <AlertCircle className="h-4 w-4" />
              Erro ao calcular audiência
            </div>
          ) : estimate ? (
            <div className="flex flex-wrap items-center gap-3">
              <Badge variant="outline" className="gap-1.5">
                <Users className="h-3.5 w-3.5" />
                {estimate.total_with_email} com e-mail
              </Badge>
              {estimate.suppressed > 0 && (
                <Badge variant="secondary" className="gap-1.5 text-muted-foreground">
                  <UserX className="h-3.5 w-3.5" />
                  {estimate.suppressed} suprimidos
                </Badge>
              )}
              <Badge className="gap-1.5 bg-primary">
                <UserCheck className="h-3.5 w-3.5" />
                {estimate.eligible} elegíveis
              </Badge>
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
