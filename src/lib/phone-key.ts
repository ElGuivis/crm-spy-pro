/**
 * Chave do telefone brasileiro para achar o mesmo número escrito de jeitos diferentes
 * (com ou sem 55, com ou sem o 9 do celular): DDD + 8 últimos dígitos.
 * Mesma regra de public.br_phone_match_key no banco. Número fora do formato devolve os dígitos.
 */
export function brPhoneMatchKey(raw: string): string {
  let d = raw.replace(/\D/g, "").replace(/^0+/, "");
  if (d.length >= 12 && d.startsWith("55")) d = d.slice(2);
  return d.length === 10 || d.length === 11 ? d.slice(0, 2) + d.slice(-8) : d;
}
