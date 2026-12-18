import { useState, useRef, useCallback, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { useTokens } from "@/contexts/TokenContext";
import { createLogger } from "@/lib/logger";
import type { ContactRow } from "@/components/bulk-campaigns/types";
import { resolveSpintax } from "@/lib/spintax";
import { brPhoneMatchKey } from "@/lib/phone-key";
import { loadRfmContacts } from "@/components/bulk-campaigns/create/loadRfmContacts";
import { safetyPayload } from "@/components/bulk-campaigns/create/safetyPayload";
import { DEFAULT_REPLY_DELAY, replyDelayPayload, type ReplyDelay } from "@/components/bulk-campaigns/create/replyDelay";
import { parseCSV, scheduledAtIso, sendingSchedulePayload, type SendingSchedule } from "@/components/bulk-campaigns/create/campaignFormUtils";

const logger = createLogger("useCreateCampaignForm");
export const DEFAULT_SCHEDULE: SendingSchedule = {
  "1": { enabled: true, start: "09:00", end: "18:00" },
  "2": { enabled: true, start: "09:00", end: "18:00" },
  "3": { enabled: true, start: "09:00", end: "18:00" },
  "4": { enabled: true, start: "09:00", end: "18:00" },
  "5": { enabled: true, start: "09:00", end: "18:00" },
  "6": { enabled: true, start: "09:00", end: "16:00" },
  "0": { enabled: false, start: "09:00", end: "16:00" },
};
const KNOWN_PHONE_KEYS = /^(telefone|phone|celular|whatsapp|número|numero)$/i;
const KNOWN_NAME_KEYS = /^(nome|name)$/i;

export function buildPreview(template: string, contact: ContactRow | undefined): string {
  if (!contact) return template;
  let msg = template;
  msg = msg.replace(/{nome}/gi, contact.name || "");
  msg = msg.replace(/{primeiro_nome}/gi, (contact.name || "").split(/\s+/)[0] || "");
  for (const [key, val] of Object.entries(contact.variables)) {
    msg = msg.replace(new RegExp(`\\{${key}\\}`, "gi"), val);
  }
  return resolveSpintax(msg);
}

interface Options {
  onCreated: () => void;
  onOpenChange: (open: boolean) => void;
  /** Diálogo aberto (para aplicar o público pré-escolhido uma vez por abertura). */
  open?: boolean;
  /** Público RFM já escolhido (vindo da Matriz RFM). */
  initialRfmAudienceId?: string;
}

export function useCreateCampaignForm({ onCreated, onOpenChange, open = false, initialRfmAudienceId }: Options) {
  const { toast } = useToast();
  const { tenantId } = useAuth();
  const { balance } = useTokens();
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const [campaignName, setCampaignName] = useState("");
  const [messageTemplate, setMessageTemplate] = useState("");
  const [selectedIntegrations, setSelectedIntegrations] = useState<string[]>([]);
  const [messageVariants, setMessageVariants] = useState<string[]>([]);
  const [replyDelay, setReplyDelay] = useState<ReplyDelay>(DEFAULT_REPLY_DELAY);
  const [delayMin, setDelayMin] = useState("120");
  const [delayMax, setDelayMax] = useState("360");
  const [contacts, setContacts] = useState<ContactRow[]>([]);
  const [fileName, setFileName] = useState("");
  const [saving, setSaving] = useState(false);
  const [extraColumns, setExtraColumns] = useState<string[]>([]);
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [mediaPreview, setMediaPreview] = useState<string | null>(null);
  const [scheduledDate, setScheduledDate] = useState("");
  const [scheduledTime, setScheduledTime] = useState("");
  const [timezone, setTimezone] = useState("America/Sao_Paulo");
  const [sendingScheduleEnabled, setSendingScheduleEnabled] = useState(false);
  const [sendingSchedule, setSendingSchedule] = useState({ ...DEFAULT_SCHEDULE });
  const [contactSource, setContactSource] = useState<"csv" | "rfm">("csv");
  const [selectedRfmAudienceId, setSelectedRfmAudienceId] = useState("");
  const [loadingRfmContacts, setLoadingRfmContacts] = useState(false);
  const [replyMessage, setReplyMessage] = useState("");
  const [dailyLimit, setDailyLimit] = useState("40");
  const [dailyStep, setDailyStep] = useState("10");

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const text = evt.target?.result as string;
        const rawData = parseCSV(text);
        if (rawData.length === 0) { toast({ title: "Planilha vazia", variant: "destructive" }); return; }
        const keys = Object.keys(rawData[0]);
        const nameKey = keys.find(k => KNOWN_NAME_KEYS.test(k)) || keys[0];
        const phoneKey = keys.find(k => KNOWN_PHONE_KEYS.test(k)) || keys[1];
        const extras = keys.filter(k => k !== nameKey && k !== phoneKey);
        setExtraColumns(extras);
        const parsed: ContactRow[] = rawData.map((row) => {
          const name = String(row[nameKey] || "").trim();
          const phone = String(row[phoneKey] || "").replace(/\D/g, "").trim();
          const variables: Record<string, string> = { nome: name, primeiro_nome: name.split(/\s+/)[0] || "" };
          for (const col of extras) {
            const varKey = col.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, "_");
            variables[varKey] = String(row[col] || "").trim();
          }
          return { name, phone, variables };
        }).filter(c => c.phone.length >= 10);
        const seenPhones = new Set<string>();
        const deduplicated = parsed.filter(c => {
          const key = brPhoneMatchKey(c.phone);
          if (seenPhones.has(key)) return false;
          seenPhones.add(key);
          return true;
        });
        const duplicatesRemoved = parsed.length - deduplicated.length;
        setContacts(deduplicated);
        toast({ title: `${deduplicated.length} contatos carregados`, description: `Arquivo "${file.name}" processado.${duplicatesRemoved > 0 ? ` ${duplicatesRemoved} duplicatas removidas.` : ""}` });
      } catch {
        toast({ title: "Erro ao ler arquivo", description: "Verifique se o arquivo é um CSV válido.", variant: "destructive" });
      }
    };
    reader.readAsText(file);
  };

  const loadRfmAudienceContacts = useCallback(async (audienceId: string) => {
    if (!audienceId || !tenantId) return;
    setLoadingRfmContacts(true);
    try {
      const result = await loadRfmContacts(audienceId, tenantId);
      setContacts(result.contacts);
      setExtraColumns(["email", "total_compras"]);
      if (result.historicOnly) {
        toast({ title: "Público só para e-mail", description: "Ele é da base histórica (sem compra há muito tempo). Use uma campanha de e-mail.", variant: "destructive" });
        return;
      }
      const skipped = result.skippedHistoric > 0 ? ` ${result.skippedHistoric} da base histórica ficaram de fora (só e-mail).` : "";
      const cut = result.leftOut > 0 ? ` O público passa do limite de 5.000: ${result.leftOut} pessoas ficaram de fora desta campanha.` : "";
      toast({
        title: `${result.contacts.length} contatos carregados da audiência RFM`,
        description: (cut + skipped).trim() || undefined,
        variant: cut ? "destructive" : undefined,
      });
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "Erro desconhecido";
      toast({ title: "Erro ao carregar contatos", description: message, variant: "destructive" });
    } finally {
      setLoadingRfmContacts(false);
    }
  }, [tenantId, toast]);

  // Público RFM vindo da Matriz RFM (?rfmAudience=): abre já com a fonte "Audiência RFM" e os contatos carregados
  const presetApplied = useRef<string | null>(null);
  useEffect(() => {
    if (!open) { presetApplied.current = null; return; }
    if (!initialRfmAudienceId || !tenantId || presetApplied.current === initialRfmAudienceId) return;
    presetApplied.current = initialRfmAudienceId;
    setContactSource("rfm");
    setSelectedRfmAudienceId(initialRfmAudienceId);
    void loadRfmAudienceContacts(initialRfmAudienceId);
  }, [open, initialRfmAudienceId, tenantId, loadRfmAudienceContacts]);

  const removeMedia = () => {
    setMediaFile(null);
    if (mediaPreview) URL.revokeObjectURL(mediaPreview);
    setMediaPreview(null);
  };

  const handleMediaUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { toast({ title: "Arquivo muito grande", description: "O limite é 10MB.", variant: "destructive" }); return; }
    setMediaFile(file);
    setMediaPreview(URL.createObjectURL(file));
  };

  const insertVariable = (varKey: string) => {
    const textarea = textareaRef.current;
    if (!textarea) { setMessageTemplate(prev => prev + `{${varKey}}`); return; }
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const newText = messageTemplate.substring(0, start) + `{${varKey}}` + messageTemplate.substring(end);
    setMessageTemplate(newText);
    setTimeout(() => {
      textarea.focus();
      const pos = start + varKey.length + 2;
      textarea.setSelectionRange(pos, pos);
    }, 0);
  };

  const resetForm = () => {
    setCampaignName(""); setMessageTemplate(""); setSelectedIntegrations([]); setMessageVariants([]); setReplyDelay(DEFAULT_REPLY_DELAY); setDelayMin("120"); setDelayMax("360");
    setContacts([]); setFileName(""); setExtraColumns([]); removeMedia();
    setScheduledDate(""); setScheduledTime(""); setTimezone("America/Sao_Paulo");
    setSendingScheduleEnabled(false); setSendingSchedule({ ...DEFAULT_SCHEDULE });
    setContactSource("csv"); setSelectedRfmAudienceId("");
    setReplyMessage(""); setDailyLimit("40"); setDailyStep("10");
  };

  const handleCreate = async () => {
    if (!tenantId || !campaignName || !messageTemplate || selectedIntegrations.length === 0 || contacts.length === 0) {
      toast({ title: "Preencha todos os campos", description: "Nome, mensagem, WhatsApp e contatos são obrigatórios.", variant: "destructive" });
      return;
    }
    const tokensNeeded = contacts.length * 2;
    if (balance < tokensNeeded) {
      toast({ title: "Tokens insuficientes", description: `Necessário: ${tokensNeeded} tokens. Saldo: ${balance}.`, variant: "destructive" });
      return;
    }
    setSaving(true);
    try {
      let mediaUrl: string | null = null;
      let mediaType = "text";
      if (mediaFile) {
        const ext = mediaFile.name.split(".").pop() || "bin";
        const filePath = `${tenantId}/${Date.now()}.${ext}`;
        const { error: upErr } = await supabase.storage.from("campaign-media").upload(filePath, mediaFile, { upsert: true });
        if (upErr) throw upErr;
        const { data: signedData, error: signErr } = await supabase.storage.from("campaign-media").createSignedUrl(filePath, 60 * 60 * 24 * 7);
        if (signErr) throw signErr;
        mediaUrl = signedData.signedUrl;
        mediaType = mediaFile.type.startsWith("image/") ? "image" : mediaFile.type.startsWith("video/") ? "video" : mediaFile.type.startsWith("audio/") ? "audio" : "document";
      }
      const scheduledAt = scheduledDate && scheduledTime ? scheduledAtIso(scheduledDate, scheduledTime, timezone) : null;
      const initialStatus = scheduledAt ? "scheduled" : "draft";
      const schedulePayload = sendingSchedulePayload(sendingScheduleEnabled, sendingSchedule);
      const insertPayload = {
        tenant_id: tenantId, name: campaignName, message_template: messageTemplate,
        message_variants: messageVariants.map((v) => v.trim()).filter(Boolean),
        whatsapp_integration_id: selectedIntegrations[0], whatsapp_integration_ids: selectedIntegrations, delay_seconds: parseInt(delayMin) || 120,
        delay_max_seconds: parseInt(delayMax) || 360, total_contacts: contacts.length,
        tokens_per_message: 2, status: initialStatus, media_url: mediaUrl, media_type: mediaType,
        scheduled_at: scheduledAt, timezone, sending_schedule: schedulePayload,
        ...safetyPayload(replyMessage, dailyLimit, dailyStep),
        ...replyDelayPayload(replyDelay),
      };
      const { data: campaign, error: campError } = await supabase.from("bulk_campaigns").insert(insertPayload).select().single();
      if (campError) throw campError;
      const contactRows = contacts.map(c => ({ campaign_id: campaign.id, tenant_id: tenantId, name: c.name, phone: c.phone, variables: c.variables }));
      for (let i = 0; i < contactRows.length; i += 500) {
        const { error: cErr } = await supabase.from("campaign_contacts").insert(contactRows.slice(i, i + 500));
        if (cErr) throw cErr;
      }
      toast({ title: "Campanha criada!", description: `${contacts.length} contatos adicionados.` });
      resetForm();
      onOpenChange(false);
      onCreated();
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "Erro desconhecido";
      logger.error("Error creating campaign", e);
      toast({ title: "Erro ao criar campanha", description: message, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  return {
    campaignName, setCampaignName, messageTemplate, setMessageTemplate,
    selectedIntegrations, setSelectedIntegrations, messageVariants, setMessageVariants, replyDelay, setReplyDelay, delayMin, setDelayMin, delayMax, setDelayMax,
    contacts, fileName, saving, extraColumns,
    mediaFile, mediaPreview, removeMedia, handleMediaUpload,
    scheduledDate, setScheduledDate, scheduledTime, setScheduledTime, timezone, setTimezone,
    sendingScheduleEnabled, setSendingScheduleEnabled, sendingSchedule, setSendingSchedule,
    contactSource, setContactSource, selectedRfmAudienceId, setSelectedRfmAudienceId,
    loadingRfmContacts, loadRfmAudienceContacts, setContacts, setFileName,
    replyMessage, setReplyMessage, dailyLimit, setDailyLimit, dailyStep, setDailyStep,
    textareaRef, insertVariable, handleFileUpload,
    resetForm, handleCreate,
  };
}
