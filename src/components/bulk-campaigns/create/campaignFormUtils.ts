/** Funções puras do formulário de criação de disparo (sem estado React). */

export type SendingSchedule = Record<string, { enabled: boolean; start: string; end: string }>;

/** CSV simples: separador vírgula, ponto e vírgula ou tab; aspas nas pontas são removidas. */
export function parseCSV(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return [];
  const headers = lines[0].split(/[,;\t]/).map(h => h.replace(/^"|"$/g, "").trim());
  return lines.slice(1).map(line => {
    const values = line.split(/[,;\t]/).map(v => v.replace(/^"|"$/g, "").trim());
    const row: Record<string, string> = {};
    headers.forEach((h, i) => { row[h] = values[i] || ""; });
    return row;
  });
}

/** Data e hora digitadas no fuso escolhido → instante UTC (ISO). */
export function scheduledAtIso(date: string, time: string, timezone: string): string {
  const dateTimeStr = `${date}T${time}:00`;
  const localDate = new Date(dateTimeStr);
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "longOffset" });
  const offsetPart = formatter.formatToParts(localDate).find(p => p.type === "timeZoneName")?.value || "";
  const match = offsetPart.match(/GMT([+-])(\d{2}):(\d{2})/);
  if (!match) return new Date(dateTimeStr).toISOString();
  const sign = match[1] === "+" ? 1 : -1;
  const offsetMs = sign * (parseInt(match[2]) * 60 + parseInt(match[3])) * 60 * 1000;
  const localOffsetMs = localDate.getTimezoneOffset() * 60 * 1000;
  return new Date(localDate.getTime() + localOffsetMs - offsetMs).toISOString();
}

/** Janela de envio gravada na campanha: só os dias ligados; null = sem janela. */
export function sendingSchedulePayload(enabled: boolean, schedule: SendingSchedule): Record<string, { start: string; end: string }> | null {
  if (!enabled) return null;
  const payload: Record<string, { start: string; end: string }> = {};
  for (const [day, config] of Object.entries(schedule)) {
    if (config.enabled) payload[day] = { start: config.start, end: config.end };
  }
  return payload;
}
