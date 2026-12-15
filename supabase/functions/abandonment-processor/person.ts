// Identidade da pessoa nos abandonos: o mesmo celular aparece com/sem 55 e com/sem o nono dígito.
import { brPhoneVariants } from "../_shared/br-phone.ts";

/** Formas em que o mesmo celular pode estar gravado: com/sem 55 e com/sem o nono dígito (além do texto original). */
export function phoneForms(raw: string | null): string[] {
  const digits = (raw ?? "").replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length < 10) return [];
  const full = digits.startsWith("55") && digits.length >= 12 ? digits : `55${digits}`;
  const out = new Set<string>([raw!]);
  for (const v of brPhoneVariants(full)) { out.add(v); out.add(v.slice(2)); }
  return [...out];
}
