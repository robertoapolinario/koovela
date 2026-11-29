import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { Kysely } from 'kysely';
import { enqueueAuditRecord } from '@koovela/platform-audit';
import { loadKeys } from '@koovela/platform-config';
import type { BackofficeDb } from './db.ts';
import { DOMAIN } from './domain.ts';
import { internalRoutes } from './http/internal.ts';
import { verifyDay } from './audit/verify.ts';
import type { SealWriter } from './audit/seal-writer.ts';
import { registerSealGauge } from './metrics.ts';
import { environmentFromConfig, sealWriterFromConfig, snapshotStoreFromConfig } from './wiring.ts';
import { syncDefinitions } from './flags/sync.ts';
import type { SnapshotStore } from './flags/store.ts';

export interface BackofficePluginOptions {
  readonly db: Kysely<BackofficeDb>;
  /** Credencial do gateway (padrão: GATEWAY_SERVICE_TOKEN). */
  readonly gatewayToken?: string;
  readonly sealWriter?: SealWriter;
  readonly environment?: string;
  /** Snapshot das flags (padrão: Redis). `false` desliga a sincronização (testes sem Redis). */
  readonly snapshots?: SnapshotStore | false;
}

/**
 * Plugin do domínio `backoffice` carregado pelo `core` (spec 004): rota interna do gateway (T018),
 * pesquisa e exportação da trilha (US3) e flags (US5).
 */
export const backofficePlugin = fp(
  async (app: FastifyInstance, opts: BackofficePluginOptions) => {
    const gatewayToken = () => opts.gatewayToken ?? loadKeys(['GATEWAY_SERVICE_TOKEN']).GATEWAY_SERVICE_TOKEN;
    const writer = opts.sealWriter ?? sealWriterFromConfig();
    // T035: a definição do repositório entra no banco e o snapshot vai ao Redis a cada início do core.
    const snapshots = opts.snapshots === false ? undefined : (opts.snapshots ?? snapshotStoreFromConfig());
    if (snapshots) app.addHook('onReady', async () => void (await syncDefinitions(opts.db, snapshots, opts.environment ?? environmentFromConfig())));
    const environment = opts.environment ?? environmentFromConfig();
    registerSealGauge(async () => (await opts.db.selectFrom('backoffice_audit_seal').select((e) => e.fn.max('written_at').as('w')).executeTakeFirst())?.w ?? null);
    await app.register(internalRoutes, {
      gatewayToken,
      record: async (r) => {
        await enqueueAuditRecord(opts.db, DOMAIN, r);
      },
      verify: (date) => verifyDay({ db: opts.db, writer, environment }, date),
    });
  },
  { name: 'backoffice' },
);
