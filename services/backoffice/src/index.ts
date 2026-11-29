import type { DomainModule } from '@koovela/platform-runtime';
import { DOMAIN as name } from './domain.ts';
import { backofficePlugin as plugin } from './plugin.ts';
import type { Kysely } from 'kysely';
import { auditIngestConsumer } from './audit/ingest.ts';
import { tenantProjectionConsumer } from './flags/tenants.ts';
import { sealPending } from './audit/verify.ts';
import type { BackofficeDb } from './db.ts';
import { environmentFromConfig, exportStoreFromConfig, lastUseFromConfig, maxSyncDaysFromConfig, sealWriterFromConfig } from './wiring.ts';
import { runPendingSearches } from './audit/search.ts';
import { runPendingExports } from './audit/export.ts';
import { cryptoFor } from './crypto.ts';
import { runHygiene } from './flags/hygiene.ts';

export * from './domain.ts';
export { backofficePlugin } from './plugin.ts';
export { ingestRecord, INGEST_TOPOLOGY } from './audit/ingest.ts';
export const migrationsDir = new URL('../migrations/', import.meta.url);

/** Domínio `backoffice` (spec 004): trilha de auditoria e feature flags, em `koovela_platform`. */
export const domainModule: DomainModule = {
  name,
  database: 'koovela_platform',
  plugin,
  hasOutbox: true,
  // Único escritor da trilha central (T017).
  consumers: [auditIngestConsumer(), tenantProjectionConsumer()],
  // Verificação diária e selo (T025/T026): a cada hora sela o dia anterior e tenta de novo os pendentes.
  jobs: [
    {
      name: 'audit-seal',
      everyMs: 3_600_000,
      run: async (db) => sealPending({ db: db as Kysely<BackofficeDb>, writer: sealWriterFromConfig(), environment: environmentFromConfig() }),
    },
    {
      // Higiene semanal das flags (T059).
      name: 'flags-hygiene',
      everyMs: 7 * 86_400_000,
      run: async (db) => runHygiene({ db: db as Kysely<BackofficeDb>, lastUse: (k) => lastUseFromConfig().get(k) }),
    },
    {
      // Consultas assíncronas e exportações (T045/T046): a cada 15 s.
      name: 'audit-queries',
      everyMs: 15_000,
      run: async (db) => {
        const deps = { db: db as Kysely<BackofficeDb>, crypto: () => cryptoFor(db as Kysely<BackofficeDb>), maxSyncDays: maxSyncDaysFromConfig() };
        await runPendingSearches(deps);
        await runPendingExports({ ...deps, store: exportStoreFromConfig(), environment: environmentFromConfig() });
      },
    },
  ],
};
