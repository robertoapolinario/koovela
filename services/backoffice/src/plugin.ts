import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { Kysely } from 'kysely';
import { enqueueAuditRecord } from '@koovela/platform-audit';
import { loadKeys } from '@koovela/platform-config';
import type { BackofficeDb } from './db.ts';
import { DOMAIN } from './domain.ts';
import { internalRoutes } from './http/internal.ts';
import { listSeals, verifyDay } from './audit/verify.ts';
import { listQueries, queryPage, searchAudit } from './audit/search.ts';
import { downloadExport, requestExport, type ExportStore } from './audit/export.ts';
import { grantDpoAccess } from './audit/dpo.ts';
import { auditRoutes } from './http/audit.ts';
import { flagsRoutes } from './http/flags.ts';
import { changeFlag, listFlags, listVersions, revertFlag } from './flags/change.ts';
import { cryptoFor, type BackofficeCrypto } from './crypto.ts';
import type { SealWriter } from './audit/seal-writer.ts';
import { registerFlagStateGauge, registerSealGauge } from './metrics.ts';
import { flagStates, runHygiene } from './flags/hygiene.ts';
import { environmentFromConfig, exportStoreFromConfig, lastUseFromConfig, maxSyncDaysFromConfig, sealWriterFromConfig, snapshotStoreFromConfig } from './wiring.ts';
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
  readonly exportStore?: ExportStore;
  /** Cifra do domínio (padrão: KEK da configuração). */
  readonly crypto?: () => Promise<BackofficeCrypto>;
  readonly maxSyncDays?: number;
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
      hygiene: () => runHygiene({ db: opts.db, lastUse: (k) => (snapshots ? lastUseFromConfig().get(k) : Promise.resolve(null)) }),
    });
    registerFlagStateGauge(() => flagStates(opts.db));
    // US3 (T047): pesquisa, exportação, selos e acesso do DPO; trilha do próprio tenant.
    const crypto = opts.crypto ?? (() => cryptoFor(opts.db));
    const store = opts.exportStore ?? exportStoreFromConfig();
    const search = { db: opts.db, crypto, maxSyncDays: opts.maxSyncDays ?? maxSyncDaysFromConfig() };
    await app.register(auditRoutes, {
      gatewayToken,
      service: {
        search: (v, f, cursor) => searchAudit(search, v, f, cursor),
        queries: (v) => listQueries(opts.db, v, (id) => `/v1/admin/audit/exports/${id}/download`),
        queryPage: (v, id, cursor) => queryPage(search, v, id, cursor),
        requestExport: (v, f, j) => requestExport(search, v, f, j),
        download: (v, id) => downloadExport({ db: opts.db, store, crypto }, v, id),
        seals: (from, to) => listSeals(opts.db, from, to),
        grantDpo: (v, i) => grantDpoAccess(opts.db, v, i),
      },
    });
    // US5 (T053): G09 — mudança controlada, histórico e reversão das flags.
    const flagStore = snapshots ?? { write: async () => undefined };
    const changeDeps = { db: opts.db, snapshots: flagStore, koovelaEnv: environment };
    await app.register(flagsRoutes, {
      gatewayToken,
      service: {
        list: () => listFlags(opts.db),
        versions: (k) => listVersions(opts.db, k),
        change: (v, i) => changeFlag(changeDeps, v, i),
        revert: (v, i) => revertFlag(changeDeps, v, i),
      },
    });
  },
  { name: 'backoffice' },
);
