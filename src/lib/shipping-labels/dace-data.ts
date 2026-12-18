/**
 * Dados da DACE resumida (contrato igual ao de supabase/functions/shipping-labels/dace.ts) e regras da
 * DC-e (chave, documento, QR-Code). A leitura da DACE A4 do Enviali fica em enviali-dace.ts.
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
