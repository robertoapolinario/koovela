import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export interface ManageLinkRateOptions {
  maxAttempts?: number;
  windowMs?: number;
  now?: () => number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/**
 * Limite por IP para o link de gestão (`/v1/a/*`) no gateway (T028, REQ-NOT-023).
 * Padrão: 50 tentativas por IP a cada 15 minutos; acima disso responde 429.
 */
export function manageLinkRatePlugin(app: FastifyInstance, opts: ManageLinkRateOptions = {}): void {
  const maxAttempts = opts.maxAttempts ?? 50;
  const windowMs = opts.windowMs ?? 15 * 60 * 1000;
  const now = opts.now ?? (() => Date.now());
  const buckets = new Map<string, Bucket>();

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const path = req.url.split('?')[0] ?? '';
    if (!path.startsWith('/v1/a/')) return;

    const ip = req.ip || 'unknown';
    const current = now();
    const existing = buckets.get(ip);

    if (!existing || existing.resetAt <= current) {
      buckets.set(ip, { count: 1, resetAt: current + windowMs });
      return;
    }

    existing.count += 1;
    if (existing.count > maxAttempts) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - current) / 1000));
      void reply.header('Retry-After', String(retryAfterSec));
      return reply.status(429).send({
        type: 'https://koovela.com/errors/too-many-requests',
        title: 'Too Many Requests',
        status: 429,
        detail: 'Muitas tentativas no link de gestão. Tente novamente mais tarde.',
      });
    }
  });
}
