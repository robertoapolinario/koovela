import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { Kysely } from 'kysely';
import { enqueueAuditRecord } from '@koovela/platform-audit';
import { loadKeys } from '@koovela/platform-config';
import type { BackofficeDb } from './db.ts';
import { DOMAIN } from './domain.ts';
import { internalRoutes } from './http/internal.ts';

export interface BackofficePluginOptions {
  readonly db: Kysely<BackofficeDb>;
  /** Credencial do gateway (padrão: GATEWAY_SERVICE_TOKEN). */
  readonly gatewayToken?: string;
}

/**
 * Plugin do domínio `backoffice` carregado pelo `core` (spec 004): rota interna do gateway (T018),
 * pesquisa e exportação da trilha (US3) e flags (US5).
 */
export const backofficePlugin = fp(
  async (app: FastifyInstance, opts: BackofficePluginOptions) => {
    const gatewayToken = () => opts.gatewayToken ?? loadKeys(['GATEWAY_SERVICE_TOKEN']).GATEWAY_SERVICE_TOKEN;
    await app.register(internalRoutes, {
      gatewayToken,
      record: async (r) => {
        await enqueueAuditRecord(opts.db, DOMAIN, r);
      },
    });
  },
  { name: 'backoffice' },
);
