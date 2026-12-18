/**
 * Clique duplo / cliques seguidos: enquanto uma preparação de público com a mesma chave está em andamento,
 * as chamadas seguintes recebem a MESMA promessa em vez de começar outra (que criaria um público repetido,
 * porque as duas leriam a lista de públicos antes de qualquer uma gravar). Sem React e sem banco.
 */
export function createInFlight<T>() {
  const running = new Map<string, Promise<T>>();
  return {
    run(key: string, start: () => Promise<T>): Promise<T> {
      const current = running.get(key);
      if (current) return current;
      const p = start().finally(() => {
        if (running.get(key) === p) running.delete(key);
      });
      running.set(key, p);
      return p;
    },
    get size(): number {
      return running.size;
    },
  };
}
