import type { DomainModule } from '@koovela/platform-runtime';
import { DOMAIN as name } from './domain.ts';
import { tenancyPlugin as plugin } from './plugin.ts';
import { provisioningConsumer } from './provisioning/job.ts';

export * from './domain.ts';
export { tenancyPlugin } from './plugin.ts';
export const migrationsDir = new URL('../migrations/', import.meta.url);

export const domainModule: DomainModule = {
  name,
  // Tabelas `tenancy_*` no espaço compartilhado (research R1; data-model §1).
  database: 'koovela_platform',
  plugin,
  hasOutbox: true,
  consumers: [provisioningConsumer()],
};
