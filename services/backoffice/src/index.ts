import type { DomainModule } from '@koovela/platform-runtime';
import { DOMAIN as name } from './domain.ts';
import { backofficePlugin as plugin } from './plugin.ts';
import type { Kysely } from 'kysely';
import { auditIngestConsumer } from './audit/ingest.ts';
import { sealPending } from './audit/verify.ts';
import type { BackofficeDb } from './db.ts';
import { environmentFromConfig, sealWriterFromConfig } from './wiring.ts';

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
  consumers: [auditIngestConsumer()],
  // Verificação diária e selo (T025/T026): a cada hora sela o dia anterior e tenta de novo os pendentes.
  jobs: [
    {
      name: 'audit-seal',
      everyMs: 3_600_000,
      run: async (db) => sealPending({ db: db as Kysely<BackofficeDb>, writer: sealWriterFromConfig(), environment: environmentFromConfig() }),
    },
  ],
};
