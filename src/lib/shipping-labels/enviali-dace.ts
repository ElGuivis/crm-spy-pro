/**
 * Lê a DACE A4 do Enviali pelo texto do PDF e devolve os dados da DACE resumida. Só entra o que está na
 * DC-e; faltou um campo = null, e a tela imprime a DACE oficial na folha própria.
 * Testes em scripts/shipping-label-dace.test.ts.
 */
import { DCE_ISSUER_NAMES, dceQrUrl, formatDaceDocument, isValidDceKey, type DaceData, type DaceParty, type PdfTextItem } from "./dace-data";
import { clean, findLine, normText, readParty, toLines, valueBelow } from "./pdf-lines";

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
  // só o valor logo abaixo do rótulo: sem ele, a DACE oficial vai na folha seguinte (palpite no cabeçalho poderia pegar outro número)
  const issuedAt = valueBelow(lines, "DATA DE EMISSAO", 0, iRem).match(dateRe)?.[0] ?? "";
  const protocol = valueBelow(lines, "PROTOCOLO DE AUTORIZACAO", 0, iRem).match(/\b\d{15,16}\b/)?.[0] ?? "";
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
