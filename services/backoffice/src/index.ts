import type { DomainModule } from '@koovela/platform-runtime';
import { DOMAIN as name } from './domain.ts';
import { backofficePlugin as plugin } from './plugin.ts';
import { auditIngestConsumer } from './audit/ingest.ts';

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
};
