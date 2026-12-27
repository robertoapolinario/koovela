import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { MissingFeeConfigError } from '../fees/config.ts';
import { loadActiveFeeConfig } from '../fees/repository.ts';
import { requireService } from './internal.ts';

export interface IdleFeeRouteOptions {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb: Kysely<any>;
  readonly serviceToken: () => string | undefined;
  readonly now?: (() => Date) | undefined;
}

/**
 * `getIdleFee` (012 → 014, REQ-FIL-034): percentual vigente da taxa de horário ocioso, para o exemplo da P08. Nulo
 * enquanto não houver configuração aprovada por duas pessoas (G26).
 */
export function registerIdleFeeRoute(app: FastifyInstance, opts: IdleFeeRouteOptions): void {
  app.get('/v1/internal/payments/idle-fee', async (req) => {
    requireService(req, opts.serviceToken());
    try {
      return { idle_fee_bps: (await loadActiveFeeConfig(opts.platformDb, opts.now?.() ?? new Date())).idleFeeBps };
    } catch (err) {
      if (err instanceof MissingFeeConfigError) return { idle_fee_bps: null };
      throw err;
    }
  });
}
