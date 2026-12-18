/**
 * Rodada automática da Loja Integrada em FILA: cada etapa (pedidos, clientes, produtos, cupons) de cada loja roda numa
 * chamada própria, e a próxima só começa quando a anterior termina (a chamada chama a função de novo com o resto da fila).
 *
 * Por quê (04/12/2026): o runtime limita ~3 s de CPU por processo, e chamadas seguidas da mesma função reaproveitam o
 * processo até ~1 s de CPU (medido no edge-runtime v1.76.2). A rodada inteira numa chamada só passava disso na Use
 * Chronic e morria em toda rodada desde 01/12 (cupons e o fim da atualização de produtos nunca rodavam, e os horários
 * de "última sincronização" paravam). Chamadas SIMULTÂNEAS dividem o mesmo limite, por isso fila e não várias de uma vez.
 */

export type SyncPart = "orders" | "customers" | "products" | "coupons";

/** Ordem da fila: pedidos de todas as lojas primeiro (avisos de status dependem deles), cupons por último. */
export const SYNC_PARTS: readonly SyncPart[] = ["orders", "customers", "products", "coupons"];

export interface ChainTask {
  integrationId: string;
  part: SyncPart;
  /** chamada manual (botão "Sincronizar"): roda mesmo se a etapa não estiver vencida nem ligada */
  force?: boolean;
  /** produtos: só atualiza os já salvos (não busca novos) */
  updateOnly?: boolean;
}

export interface Chain {
  tasks: ChainTask[];
  startedAt: number;
}

/** Uma etapa não começa depois disto (o cron roda a cada 5 min; a próxima rodada pega o que ficou). */
export const CHAIN_MAX_MS = 4 * 60 * 1000;

/**
 * Folga na regra "já está na hora": o horário gravado é o FIM da etapa, que termina minutos depois do cron que a
 * iniciou. Sem folga, intervalo de 5 min virava 10 (o cron seguinte achava cedo demais). Com 4 min (o período do cron
 * menos 1 min): intervalo 5 roda em todo cron, 10 a cada 2 crons, 60 a cada hora.
 */
export const DUE_SLACK_MS = 4 * 60 * 1000;

export interface IntegrationSchedule {
  id: string;
  [key: string]: unknown;
}

/** A etapa está ligada e já passou o intervalo dela (minutos, padrão 5) desde a última vez que terminou. */
export function isPartDue(integration: IntegrationSchedule, part: SyncPart, now: number): boolean {
  if (integration[`auto_sync_${part}`] !== true) return false;
  const last = integration[`last_sync_${part}_at`];
  const lastMs = typeof last === "string" ? Date.parse(last) : NaN;
  if (!Number.isFinite(lastMs)) return true;
  const interval = Number(integration[`auto_sync_${part}_interval`]) || 5;
  return now - lastMs >= Math.max(interval * 60 * 1000 - DUE_SLACK_MS, 0);
}

/** Fila da rodada do cron: as etapas vencidas de cada loja, na ordem de SYNC_PARTS. */
export function buildChain(integrations: IntegrationSchedule[], now: number): ChainTask[] {
  const tasks: ChainTask[] = [];
  for (const part of SYNC_PARTS) {
    for (const integration of integrations) {
      if (isPartDue(integration, part, now)) tasks.push({ integrationId: integration.id, part });
    }
  }
  return tasks;
}

/**
 * Fila da chamada avulsa (loja e/ou tipo informados; 18/12/2026): as mesmas etapas que antes rodavam todas numa
 * chamada só (e podiam passar do limite de CPU), agora uma por chamada. Manual = `force` (roda mesmo fora do
 * intervalo); sem manual, só as etapas vencidas.
 */
export function buildRequestedChain(
  integrations: IntegrationSchedule[], syncType: string | null, manual: boolean, updateOnly: boolean, now: number,
): ChainTask[] {
  const tasks: ChainTask[] = [];
  for (const part of SYNC_PARTS) {
    if (syncType && syncType !== part) continue;
    for (const integration of integrations) {
      if (!manual && !isPartDue(integration, part, now)) continue;
      tasks.push({
        integrationId: integration.id, part,
        ...(manual ? { force: true } : {}),
        ...(updateOnly && part === "products" ? { updateOnly: true } : {}),
      });
    }
  }
  return tasks;
}

/** Lê a fila do corpo da chamada (`{ chain: [...], chainStartedAt }`); null se não for uma continuação válida. */
export function parseChain(body: Record<string, unknown>): Chain | null {
  if (!Array.isArray(body.chain)) return null;
  const tasks: ChainTask[] = [];
  for (const t of body.chain) {
    if (!t || typeof t !== "object") return null;
    const { integrationId, part, force, updateOnly } = t as Record<string, unknown>;
    if (typeof integrationId !== "string" || !SYNC_PARTS.includes(part as SyncPart)) return null;
    tasks.push({
      integrationId, part: part as SyncPart,
      ...(force === true ? { force: true } : {}),
      ...(updateOnly === true ? { updateOnly: true } : {}),
    });
  }
  const startedAt = Number(body.chainStartedAt);
  if (tasks.length === 0 || !Number.isFinite(startedAt)) return null;
  return { tasks, startedAt };
}

/** A etapa da vez pode começar? (não começa se a fila passou de CHAIN_MAX_MS) */
export function chainExpired(chain: Chain, now: number): boolean {
  return now - chain.startedAt > CHAIN_MAX_MS;
}
