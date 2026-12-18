/**
 * Dados da DACE resumida (contrato igual ao de supabase/functions/shipping-labels/dace.ts) e leitura da
 * DACE A4 do Enviali pelo texto do PDF. Só entra o que está na DC-e; faltou um campo = null, e a tela
 * imprime a DACE oficial na folha própria. Testes em scripts/shipping-label-dace.test.ts.
 */

export interface DaceParty { document: string; name: string; cityUf: string; address: string }

export interface DaceData {
  key: string;
  number: string;
  series: string;
  issuedAt: string;
  protocol: string;
  transport: string;
  sender: DaceParty;
  recipient: DaceParty;
  issuer: { document: string; name: string };
  qrUrl: string;
}

export interface PdfTextItem { text: string; x: number; y: number; width: number; height: number }

/** Chave da DC-e: 44 dígitos, modelo 99 e dígito verificador (módulo 11, pesos 2..9). */
export function isValidDceKey(key: string): boolean {
  if (!/^\d{44}$/.test(key) || key.slice(20, 22) !== "99") return false;
  let sum = 0;
  let weight = 2;
  for (let i = 42; i >= 0; i--) {
    sum += Number(key[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const rest = sum % 11;
  return Number(key[43]) === (rest < 2 ? 0 : 11 - rest);
}

/** Chave em onze blocos de quatro dígitos (MOC DC-e, DACE 1.4). */
export const keyBlocks = (key: string) => key.replace(/(\d{4})(?=\d)/g, "$1 ");

/** CPF vira NNN.***.***-NN (NT 2024.001); CNPJ sai formatado; outro tamanho = vazio. */
export function formatDaceDocument(raw: string): string {
  const d = raw.replace(/\D/g, "");
  if (d.length === 11) return `${d.slice(0, 3)}.***.***-${d.slice(9)}`;
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  return "";
}

export const dceQrUrl = (key: string, env = "1") => `https://www.fazenda.pr.gov.br/dce/qrcode?chDCe=${key}&tpAmb=${env}`;

export const DCE_ISSUER_NAMES: Record<string, string> = {
  "02351877001396": "LWSA S/A",
  "37571048000160": "LOJA INTEGRADA TECNOLOGIA PARA SOFTWARES S.A",
};

// ---------- leitura da DACE A4 do Enviali ----------

interface Line { y: number; items: PdfTextItem[]; text: string; norm: string }

/** Sem acento, maiúsculas e espaços simples (para achar rótulos). */
export const normText = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim().toUpperCase();
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** Agrupa os pedaços em linhas (de cima para baixo, da esquerda para a direita). */
export function toLines(items: PdfTextItem[]): Line[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const it of sorted) {
    const tol = Math.max(1.5, Math.min(it.height || 0, 12) * 0.4);
    const line = lines.find((l) => Math.abs(l.y - it.y) <= tol);
    if (line) line.items.push(it);
    else lines.push({ y: it.y, items: [it], text: "", norm: "" });
  }
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    l.text = clean(l.items.map((i) => i.text).join(" "));
    l.norm = normText(l.text);
  }
  return lines.sort((a, b) => b.y - a.y);
}

const findLine = (lines: Line[], label: string, from = 0, to = lines.length) => {
  for (let i = from; i < to; i++) if (lines[i].norm.includes(label)) return i;
  return -1;
};

/** Pedaço que é (ou começa com) o rótulo, dentro das linhas [from, to). */
function findLabel(lines: Line[], label: string, from: number, to: number): { line: number; item: PdfTextItem } | null {
  for (let i = from; i < to; i++) {
    const item = lines[i].items.find((it) => normText(it.text).startsWith(label));
    if (item) return { line: i, item };
  }
  return null;
}

/** Valor logo abaixo de um rótulo, na mesma coluna (até o próximo rótulo à direita). */
function valueBelow(lines: Line[], label: string, from: number, to: number): string {
  const hit = findLabel(lines, label, from, to);
  if (!hit) return "";
  const right = lines[hit.line].items.find((it) => it.x > hit.item.x + 1)?.x ?? Infinity;
  for (let i = hit.line + 1; i < to; i++) {
    const inColumn = lines[i].items.filter((it) => it.x >= hit.item.x - 12 && it.x < right - 2);
    if (inColumn.length) return clean(inColumn.map((it) => it.text).join(" "));
  }
  return "";
}

/** Texto das linhas [from, to) numa faixa de x. */
function columnText(lines: Line[], from: number, to: number, minX: number, maxX: number): string[] {
  const out: string[] = [];
  for (let i = from; i < to; i++) {
    const t = clean(lines[i].items.filter((it) => it.x >= minX && it.x < maxX).map((it) => it.text).join(" "));
    if (t) out.push(t);
  }
  return out;
}

/**
 * Bloco de remetente/destinatário/emissor: rótulos "Documento|CNPJ" e "Nome" lado a lado; abaixo
 * "Endereço" (coluna da direita) e "Cidade/UF" (esquerda). Devolve os textos crus.
 */
function readParty(lines: Line[], from: number, to: number, docLabel: string) {
  const head = findLabel(lines, docLabel, from, to);
  const nome = findLabel(lines, "NOME", from, to);
  if (!head || !nome || nome.line !== head.line) return null;
  const split = nome.item.x - 4;
  const end = findLabel(lines, "ENDERECO", head.line + 1, to);
  const city = findLabel(lines, "CIDADE/UF", head.line + 1, to);
  const docEnd = city ? city.line : end ? end.line + 1 : to;
  const document = columnText(lines, head.line + 1, docEnd, -Infinity, split).join(" ");
  const name = columnText(lines, head.line + 1, end ? end.line : to, split, Infinity).join(" ");
  const address = end ? columnText(lines, end.line + 1, to, split, Infinity) : [];
  const cityUf = city ? columnText(lines, city.line + 1, to, -Infinity, split).join(" ") : "";
  return { document, name, address, cityUf };
}

const EXTRA_LABEL_WORDS = new Set(["INFORMACOES", "COMPLEMENTARES", "ADICIONAIS", "DO", "FISCO"]);
const KEY_RE = /\b(\d{4}(?:\s+\d{4}){10})\b/;

/**
 * Lê a DACE A4 do Enviali (texto do pdf.js). null = não achou algum campo, ou o caso não é o normal
 * (homologação, contingência, informações complementares preenchidas).
 */
export function parseEnvialiDace(pages: PdfTextItem[][]): DaceData | null {
  if (!pages.length) return null;
  const lines = toLines(pages[0]);
  const all = pages.flatMap((p) => toLines(p));
  if (all.some((l) => /HOMOLOGACAO|CONTINGENCIA|SEM VALOR FISCAL/.test(l.norm))) return null;

  const iRem = findLine(lines, "IDENTIFICACAO DO REMETENTE");
  const iDest = findLine(lines, "IDENTIFICACAO DO DESTINATARIO", iRem + 1);
  const iIssuer = findLine(lines, "IDENTIFICACAO DO FISCO", iDest + 1);
  if (iRem < 1 || iDest < 0 || iIssuer < 0) return null;
  let iEnd = findLine(lines, "IDENTIFICACAO DOS BENS", iIssuer + 1);
  if (iEnd < 0) iEnd = findLine(lines, "DADOS ADICIONAIS", iIssuer + 1);
  if (iEnd < 0) iEnd = lines.length;

  // cabeçalho
  const header = lines.slice(0, iRem);
  const headerText = header.map((l) => l.text).join("   ");
  const keyMatch = header.map((l) => l.text.match(KEY_RE)).find(Boolean) ?? headerText.match(KEY_RE);
  const key = keyMatch ? keyMatch[1].replace(/\s+/g, "") : "";
  if (!isValidDceKey(key) || key[34] !== "1") return null; // tpEmis 1 = emissão normal
  const number = headerText.match(/N\s*[º°]\s*\.?\s*(\d{1,9})\b/)?.[1] ?? "";
  const series = normText(headerText).match(/SERIE\s*:?\s*(\d{1,3})\b/)?.[1] ?? "";
  if (!number || !series) return null;
  if (Number(key.slice(25, 34)) !== Number(number) || Number(key.slice(22, 25)) !== Number(series)) return null;

  const dateRe = /\d{2}[-/.]\d{2}[-/.]\d{4}(?:\s+\d{2}:\d{2}(?::\d{2})?)?/;
  const issuedAt = valueBelow(lines, "DATA DE EMISSAO", 0, iRem).match(dateRe)?.[0] ?? headerText.match(dateRe)?.[0] ?? "";
  const protocol = (valueBelow(lines, "PROTOCOLO DE AUTORIZACAO", 0, iRem).match(/\b\d{15,16}\b/)
    ?? headerText.replace(KEY_RE, " ").match(/\b\d{15,16}\b/))?.[0] ?? "";
  let transport = valueBelow(lines, "MODALIDADE DO TRANSPORTE", 0, iRem);
  if (!/^\d\s*-\s*\S/.test(transport)) transport = headerText.match(/\b0\s*-\s*Correios\b/i)?.[0] ?? "";
  if (!issuedAt || !/^\d{15,16}$/.test(protocol) || !transport) return null;

  // partes
  const sender = readParty(lines, iRem + 1, iDest, "DOCUMENTO");
  const recipient = readParty(lines, iDest + 1, iIssuer, "DOCUMENTO");
  const issuer = readParty(lines, iIssuer + 1, iEnd, "CNPJ");
  if (!sender || !recipient || !issuer) return null;
  const party = (p: NonNullable<typeof sender>): DaceParty | null => {
    const document = formatDaceDocument(p.document);
    if (!document || !p.name || !p.cityUf || !p.address.length) return null;
    return { document, name: p.name, cityUf: p.cityUf, address: p.address.join(", ") };
  };
  const from = party(sender);
  const to = party(recipient);
  const issuerCnpj = issuer.document.replace(/\D/g, "");
  if (!from || !to || issuerCnpj !== key.slice(6, 20)) return null;
  const issuerName = DCE_ISSUER_NAMES[issuerCnpj] ?? issuer.name;
  if (!issuerName) return null;

  // dados adicionais: o modelo resumido não tem onde pôr; preenchido = folha própria
  const iAdd = findLine(all, "DADOS ADICIONAIS");
  if (iAdd < 0) return null;
  const iObs = findLine(all, "OBSERVACOES", iAdd + 1);
  const extra = all.slice(iAdd + 1, iObs < 0 ? Math.min(all.length, iAdd + 4) : iObs)
    .flatMap((l) => l.items.map((it) => normText(it.text)))
    .filter((t) => t && t !== "-" && !t.split(" ").every((w) => EXTRA_LABEL_WORDS.has(w)));
  if (extra.length) return null;

  return {
    key,
    number,
    series,
    issuedAt,
    protocol,
    transport: clean(transport),
    sender: from,
    recipient: to,
    issuer: { document: formatDaceDocument(issuerCnpj), name: issuerName },
    qrUrl: dceQrUrl(key),
  };
}
