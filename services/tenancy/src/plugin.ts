import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { Kysely } from 'kysely';
import { loadKeys } from '@koovela/platform-config';
import type { TenancyDb } from './db.ts';
import { internalRoutes } from './http/internal.ts';
import { requestProvisioning } from './provisioning/provision.ts';
import { getTenantView } from './tenants.ts';

export interface TenancyPluginOptions {
  /** Conexão do `tenancy` em `koovela_platform` (DomainModule.database). */
  readonly db: Kysely<TenancyDb>;
  readonly serviceToken?: string | undefined;
  readonly allowFaultInjection?: boolean;
}

/**
 * Plugin do domínio carregado pelo runtime `core` (D44). Rotas `/v1/internal/tenancy` (T032; T061
 * na US5) num escopo encapsulado, com o próprio tratamento de erro em Problem Details. A API de
 * operação `/v1/admin/tenancy` (T071) chega na US4.
 */
export const tenancyPlugin = fp(
  async (app: FastifyInstance, opts: TenancyPluginOptions) => {
    const cfg = opts.serviceToken === undefined || opts.allowFaultInjection === undefined ? loadKeys(['TENANCY_SERVICE_TOKEN', 'KOOVELA_ENV']) : undefined;
    await app.register(internalRoutes, {
      service: {
        provision: (cmd) => requestProvisioning(opts.db, cmd),
        status: (id) => getTenantView(opts.db, id),
      },
      token: opts.serviceToken ?? cfg?.TENANCY_SERVICE_TOKEN,
      allowFaultInjection: opts.allowFaultInjection ?? ['local', 'test'].includes(String(cfg?.KOOVELA_ENV)),
    });
  },
  { name: 'koovela-tenancy', fastify: '5.x' },
);
