// zod 4 com as mensagens padrão do zod 3 (troca de versão em 29/11/2026 por causa do aviso de segurança do zod <4.6.6).
// O zod 4 mudou o texto em inglês que aparece quando o schema NÃO tem mensagem própria (ex.: "Number must be greater
// than or equal to 0" virou "Too small: expected number to be >=0"). Para a troca não mudar nada na tela, este módulo
// devolve os textos do zod 3 nos casos usados pelos formulários; o resto cai no padrão do zod 4. Mensagens próprias
// dos schemas (as em português) continuam com prioridade. Nos formulários, importe `z` daqui, não de "zod".
import { z } from "zod";

type V3Kind = "string" | "number" | "array";

/** Nome do tipo recebido como o zod 3 escrevia ("nan", "array", "null"...). */
function v3Received(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (typeof value === "number") return Number.isNaN(value) ? "nan" : "number";
  if (Array.isArray(value)) return "array";
  if (value instanceof Date) return "date";
  if (value instanceof Map) return "map";
  if (value instanceof Set) return "set";
  if (typeof value === "object" && typeof (value as { then?: unknown }).then === "function") return "promise";
  return typeof value;
}

const joinValues = (values: readonly unknown[]): string =>
  values.map((v) => (typeof v === "string" ? `'${v}'` : String(v))).join(" | ");

function tooSmall(origin: string, min: number | bigint, inclusive: boolean | undefined, exact: boolean | undefined): string | undefined {
  const kind = origin as V3Kind;
  if (kind === "array") return `Array must contain ${exact ? "exactly" : inclusive ? "at least" : "more than"} ${min} element(s)`;
  if (kind === "string") return `String must contain ${exact ? "exactly" : inclusive ? "at least" : "over"} ${min} character(s)`;
  if (kind === "number") return `Number must be ${exact ? "exactly equal to " : inclusive ? "greater than or equal to " : "greater than "}${min}`;
  return undefined;
}

function tooBig(origin: string, max: number | bigint, inclusive: boolean | undefined, exact: boolean | undefined): string | undefined {
  const kind = origin as V3Kind;
  if (kind === "array") return `Array must contain ${exact ? "exactly" : inclusive ? "at most" : "less than"} ${max} element(s)`;
  if (kind === "string") return `String must contain ${exact ? "exactly" : inclusive ? "at most" : "under"} ${max} character(s)`;
  if (kind === "number") return `Number must be ${exact ? "exactly" : inclusive ? "less than or equal to" : "less than"} ${max}`;
  return undefined;
}

const v3Messages: z.core.$ZodErrorMap = (iss) => {
  switch (iss.code) {
    case "invalid_type":
      if (iss.input === undefined) return "Required";
      if (iss.expected === "int") return "Expected integer, received float";
      return `Expected ${iss.expected}, received ${v3Received(iss.input)}`;
    case "too_small":
      return tooSmall(iss.origin, iss.minimum, iss.inclusive, iss.exact);
    case "too_big":
      return tooBig(iss.origin, iss.maximum, iss.inclusive, iss.exact);
    case "invalid_value": {
      const kind = (iss.inst as { _zod?: { def?: { type?: string } } } | undefined)?._zod?.def?.type;
      if (kind === "literal" && iss.values.length === 1) return `Invalid literal value, expected ${JSON.stringify(iss.values[0])}`;
      if (kind === "enum") return `Invalid enum value. Expected ${joinValues(iss.values)}, received '${String(iss.input)}'`;
      return undefined;
    }
    default:
      return undefined;
  }
};

z.config({ customError: v3Messages });

export { z };
