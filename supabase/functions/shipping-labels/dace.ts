// Dados da DACE resumida (Declaração Auxiliar de Conteúdo eletrônica) para a tela montar etiqueta + DACE
// na mesma folha 10x15. Só dados que estão na DC-e (MOC DC-e, DACE.html): nada de pedido, loja ou logo.
// Funções puras (testes em supabase/functions/tests/shipping-labels.test.ts).

export interface DaceParty {
  /** CPF mascarado (NNN.***.***-NN, recomendação da NT 2024.001) ou CNPJ formatado */
  document: string;
  name: string;
  cityUf: string;
  address: string;
}

export interface DaceData {
  /** chave de acesso, 44 dígitos */
  key: string;
  number: string;
  series: string;
  /** data/hora de emissão como sai na DACE */
  issuedAt: string;
  protocol: string;
  /** modalidade do transporte como sai na DACE (ex.: "2-42584754000186") */
  transport: string;
  sender: DaceParty;
  recipient: DaceParty;
  /** fisco, marketplace ou transportador que emitiu a DC-e */
  issuer: { document: string; name: string };
  /** conteúdo do QR Code */
  qrUrl: string;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? v as Obj : {});
const text = (v: unknown): string => {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
};
const digits = (v: unknown): string => text(v).replace(/\D/g, "");
const upper = (s: string) => s.toLocaleUpperCase("pt-BR");

/** Chave da DC-e: 44 dígitos, modelo 99 e dígito verificador (módulo 11, pesos 2..9) corretos */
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

/** CPF vira NNN.***.***-NN; CNPJ sai formatado; outro tamanho = vazio (inválido) */
export function formatDaceDocument(raw: unknown): string {
  const d = digits(raw);
  if (d.length === 11) return `${d.slice(0, 3)}.***.***-${d.slice(9)}`;
  if (d.length === 14) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`;
  return "";
}

/** Data/hora UTC da API em horário de Brasília (UTC-3, sem horário de verão desde 2019): dd/mm/aaaa hh:mm */
export function brtDateTime(iso: unknown): string {
  const ms = Date.parse(text(iso));
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms - 3 * 3600_000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export const dceQrUrl = (key: string, env = "1") => `https://www.fazenda.pr.gov.br/dce/qrcode?chDCe=${key}&tpAmb=${env}`;

/** Nome do emissor da DC-e pelo CNPJ da chave (como sai na DACE oficial) */
export const DCE_ISSUER_NAMES: Record<string, string> = {
  "02351877001396": "LWSA S/A", // Melhor Envio
  "37571048000160": "LOJA INTEGRADA TECNOLOGIA PARA SOFTWARES S.A", // Enviali
};

/**
 * "Modalidade do transporte" que o Melhor Envio imprime por transportadora: a API não devolve o CNPJ.
 * Conferido em 12 DACEs reais (17/12/2026). Transportadora fora da lista: a DACE sai na folha própria.
 */
export const ME_TRANSPORT_BY_COMPANY: Record<string, string> = {
  correios: "0-34028316000103",
  jadlog: "2-04884082001611",
  jet: "2-42584754000186",
  loggi: "2-18277493000177",
};
const companyKey = (name: string) => name.normalize("NFD").replace(/[^a-zA-Z]/g, "").toLowerCase();

function meParty(raw: unknown): DaceParty | null {
  const p = obj(raw);
  const company = digits(p.company_document);
  const document = formatDaceDocument(company.length === 14 ? company : p.document);
  const name = upper(text(p.name));
  const city = text(p.city);
  const uf = text(p.state_abbr);
  const street = text(p.address);
  if (!document || !name || !city || !uf || !street) return null;
  const number = text(p.location_number);
  const district = text(p.district);
  const address = upper(`${street}${number ? `, ${number}` : ""}${district ? ` - ${district}` : ""}`);
  return { document, name, cityUf: upper(`${city}-${uf}`), address };
}

/**
 * DACE resumida de um pedido do Melhor Envio (item de GET /me/orders). null = falta algum dado ou o caso
 * não é o normal (cancelada, contingência, homologação): a tela usa o PDF da DACE do ME na folha própria.
 */
export function meDaceData(raw: unknown): DaceData | null {
  const r = obj(raw);
  const dce = obj(r.dce);
  const key = digits(dce.full_key);
  if (!isValidDceKey(key) || dce.canceled_at) return null;
  if (key[34] !== "1") return null; // tpEmis 1 = normal (contingência pede frase própria na DACE)
  const env = text(dce.env) || "1";
  if (env !== "1") return null; // homologação pede "EMITIDA EM HOMOLOGAÇÃO"
  const protocol = digits(dce.protocol);
  const number = digits(dce.number);
  const series = text(dce.serie);
  const issuedAt = brtDateTime(dce.created_at);
  if (!/^\d{15,16}$/.test(protocol) || !number || !/^\d{1,3}$/.test(series) || !issuedAt) return null;
  // número e série têm de bater com a chave
  if (Number(key.slice(25, 34)) !== Number(number) || Number(key.slice(22, 25)) !== Number(series)) return null;
  const transport = ME_TRANSPORT_BY_COMPANY[companyKey(text(obj(obj(r.service).company).name))];
  const issuerCnpj = key.slice(6, 20);
  const issuerName = DCE_ISSUER_NAMES[issuerCnpj];
  const sender = meParty(r.from);
  const recipient = meParty(r.to);
  if (!transport || !issuerName || !sender || !recipient) return null;
  return {
    key,
    number,
    series,
    issuedAt,
    protocol,
    transport,
    sender,
    recipient,
    issuer: { document: formatDaceDocument(issuerCnpj), name: issuerName },
    qrUrl: dceQrUrl(key, env),
  };
}
