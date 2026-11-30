/**
 * Limite de 1 requisição por segundo ao Nominatim (política de uso do OSM; spec 005, research R6):
 * uma fila serial por processo e, com Redis, uma trava curta compartilhada entre processos
 * (`SET NX PX`), para os `workers` e o `core` não somarem chamadas.
 */
export interface SpacingLock {
  /** Tenta ocupar a janela; `true` se conseguiu. */
  tryAcquire(windowMs: number): Promise<boolean>;
}

export interface RateLimiter {
  run<T>(fn: () => Promise<T>): Promise<T>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function intervalLimiter(minIntervalMs: number, lock?: SpacingLock, now: () => number = Date.now): RateLimiter {
  let chain: Promise<unknown> = Promise.resolve();
  let last = -Infinity;
  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      const next = chain.then(async () => {
        const wait = last + minIntervalMs - now();
        if (wait > 0) await sleep(wait);
        if (lock) while (!(await lock.tryAcquire(minIntervalMs))) await sleep(Math.max(50, minIntervalMs / 4));
        last = now();
        return fn();
      });
      chain = next.catch(() => undefined);
      return next;
    },
  };
}

/** Trava compartilhada no Redis (`geo:nominatim:lock`, chave global por definição: não há tenant). */
export function redisSpacingLock(redis: { set(key: string, value: string, px: 'PX', ms: number, nx: 'NX'): Promise<unknown> }, key: string): SpacingLock {
  return { tryAcquire: async (ms) => (await redis.set(key, '1', 'PX', ms, 'NX')) === 'OK' };
}
