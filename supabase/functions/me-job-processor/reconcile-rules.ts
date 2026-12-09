// Regras puras da conferência Melhor Envio -> Loja Integrada (sem banco), testadas em tests/me-reconcile-rules-unit.test.ts.

export type MeTerminal = "posted" | "delivered";

/** Status da loja que a situação da etiqueta pode fazer AVANÇAR. Nunca volta (entregue, cancelado e devolvido não mudam). */
const ADVANCE_FROM: Record<MeTerminal, readonly string[]> = {
  posted: ["Pedido Pago", "Pedido em separação"],
  delivered: ["Pedido Pago", "Pedido em separação", "Pedido Enviado"],
};

export const MATE_STATUSES: readonly string[] = ADVANCE_FROM.delivered;

export function liStatusFor(me: MeTerminal): string {
  return me === "delivered" ? "Pedido Entregue" : "Pedido Enviado";
}

export function shouldAdvance(current: string | null | undefined, me: MeTerminal): boolean {
  return ADVANCE_FROM[me].includes(String(current ?? ""));
}

/**
 * Rastreios que identificam a caixa: o da etiqueta (transportadora: 888..., 182447..., LGI-...) e o que a loja gravou no
 * pedido ligado (pode ser o código do próprio Melhor Envio, ME262...). Códigos curtos demais são ignorados.
 */
export function boxTrackingCodes(...codes: (string | null | undefined)[]): string[] {
  return [...new Set(codes.map((c) => String(c ?? "").trim()).filter((c) => c.length >= 8))];
}

/** Rastreio -> situação da etiqueta; se o mesmo código aparece em duas etiquetas, "delivered" vence. */
export function statusByTrackingCode(
  shipments: { status: string; tracking_code?: string | null; li_order_id?: string | null }[],
  liTrackingByOrderId: Map<string, string | null>,
): Map<string, MeTerminal> {
  const out = new Map<string, MeTerminal>();
  for (const s of shipments) {
    if (s.status !== "posted" && s.status !== "delivered") continue;
    const linked = s.li_order_id ? liTrackingByOrderId.get(s.li_order_id) : null;
    for (const code of boxTrackingCodes(s.tracking_code, linked)) {
      if (out.get(code) !== "delivered") out.set(code, s.status);
    }
  }
  return out;
}
