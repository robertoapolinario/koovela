export * from './domain.ts';
export { tenancyPlugin } from './plugin.ts';
export const migrationsDir = new URL('../migrations/', import.meta.url);

import type { DomainModule } from '@koovela/platform-runtime';
import { DOMAIN as name } from './domain.ts';
import { tenancyPlugin as plugin } from './plugin.ts';

export const domainModule: DomainModule = {
  name,
  plugin,
  // A outbox do `tenancy` nasce com as tabelas de koovela_platform (T019); até lá o relay não roda.
  hasOutbox: false,
};
