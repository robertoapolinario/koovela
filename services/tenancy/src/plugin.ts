import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { Kysely } from 'kysely';
import { loadKeys } from '@koovela/platform-config';
import type { TenancyDb } from './db.ts';
import { listMigrationFailures, listMigrationRuns, listTenantsForOps, runOpsAction } from './admin/service.ts';
import { adminRoutes } from './http/admin.ts';
import { internalRoutes } from './http/internal.ts';
import { transitionTenant } from './lifecycle/commands.ts';
import { requestProvisioning } from './provisioning/provision.ts';
import { publishProvisionalAudit } from './ops-log.ts';
import { registerRegistryGauges } from './metrics.ts';
import { getTenantView, registrySource } from './tenants.ts';
import { businessRoutes } from './http/business.ts';
import { businessApi, type ApiDeps } from './business-api.ts';
import { cryptoFor } from './crypto.ts';
import { sharedSpaces } from './tenant-db.ts';
import { releaseFromSnapshot } from './release-flag.ts';

export interface TenancyPluginOptions {
  /** Conexão do `tenancy` em `koovela_platform` (DomainModule.database). */
  readonly db: Kysely<TenancyDb>;
  readonly serviceToken?: string | undefined;
  /** Credencial do gateway (G03 exige o ator da Gestão; spec 003, T068). `''` desliga, nos testes da 002. */
  readonly gatewayToken?: string;
  readonly allowFaultInjection?: boolean;
  /** Ambiente das execuções de migração mostradas na G03 (padrão: KOOVELA_ENV). */
  readonly environment?: string;
  /** Medidas do registro (T050). Desligadas nos testes que não precisam delas. */
  readonly gauges?: false | { readonly environment: string; readonly schemaLimit: number };
  /** Spec 005: espaços e dependências da API de negócio (os testes injetam; `false` desliga). Padrão: da configuração. */
  readonly business?: false | Partial<ApiDeps> | undefined;
  /** Flag de liberação da 005 (padrão: snapshot das flags no Redis, como na borda). */
  readonly releaseOn?: (ctx: { readonly tenantId?: string | undefined }) => boolean;
}

/**
 * Plugin do domínio carregado pelo runtime `core` (D44). Rotas `/v1/internal/tenancy` (T032; T061
 * na US5) num escopo encapsulado, com o próprio tratamento de erro em Problem Details. A API de
 * operação `/v1/admin/tenancy` (T071) chega na US4.
 */
export const tenancyPlugin = fp(
  async (app: FastifyInstance, opts: TenancyPluginOptions) => {
    const cfg = opts.serviceToken === undefined || opts.allowFaultInjection === undefined || opts.gauges === undefined ? loadKeys(['TENANCY_SERVICE_TOKEN', 'KOOVELA_ENV', 'TENANT_SCHEMA_LIMIT']) : undefined;
    const gauges = opts.gauges ?? (cfg ? { environment: String(cfg.KOOVELA_ENV), schemaLimit: Number(cfg.TENANT_SCHEMA_LIMIT) } : false);
    if (gauges) registerRegistryGauges(registrySource(opts.db, gauges.environment, gauges.schemaLimit));
    await app.register(internalRoutes, {
      service: {
        provision: (cmd) => requestProvisioning(opts.db, cmd),
        status: (id) => getTenantView(opts.db, id),
        transition: (cmd) => transitionTenant(opts.db, cmd),
        exportProvisionalAudit: () => publishProvisionalAudit(opts.db),
      },
      token: opts.serviceToken ?? cfg?.TENANCY_SERVICE_TOKEN,
      allowFaultInjection: opts.allowFaultInjection ?? ['local', 'test'].includes(String(cfg?.KOOVELA_ENV)),
    });
    // T071: API da tela G03, atrás do gateway (Cloudflare Access do grupo SRE).
    const environment = opts.environment ?? String(cfg?.KOOVELA_ENV ?? loadKeys(['KOOVELA_ENV']).KOOVELA_ENV);
    await app.register(adminRoutes, {
      service: {
        listTenants: (q) => listTenantsForOps(opts.db, q),
        listRuns: () => listMigrationRuns(opts.db, environment),
        listFailures: (runId) => listMigrationFailures(opts.db, environment, runId),
        runAction: (cmd) => runOpsAction(opts.db, environment, cmd),
      },
      token: opts.serviceToken ?? cfg?.TENANCY_SERVICE_TOKEN,
      gatewayToken: () => opts.gatewayToken ?? loadKeys(['GATEWAY_SERVICE_TOKEN']).GATEWAY_SERVICE_TOKEN,
    });
    // Spec 005: negócio, filiais, onboarding, página pública e ações mínimas do back-office.
    const spaces = opts.business === false || (opts.business === undefined && opts.serviceToken !== undefined && !process.env.MYSQL_HOST) ? undefined : (opts.business?.spaces ?? sharedSpaces());
    if (spaces) {
      await app.register(businessRoutes, {
        api: businessApi({ crypto: () => cryptoFor(spaces.platform), ...(opts.business || {}), spaces }),
        gatewayToken: () => opts.gatewayToken ?? loadKeys(['GATEWAY_SERVICE_TOKEN']).GATEWAY_SERVICE_TOKEN,
        serviceToken: () => opts.serviceToken ?? cfg?.TENANCY_SERVICE_TOKEN,
        allowFakeEvents: opts.allowFaultInjection ?? ['local', 'test'].includes(String(cfg?.KOOVELA_ENV)),
        releaseOn: opts.releaseOn ?? releaseFromSnapshot(),
      });
    }
  },
  { name: 'koovela-tenancy', fastify: '5.x' },
);
