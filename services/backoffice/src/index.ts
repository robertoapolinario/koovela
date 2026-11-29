import type { DomainModule } from '@koovela/platform-runtime';
import { DOMAIN as name } from './domain.ts';

export * from './domain.ts';
export const migrationsDir = new URL('../migrations/', import.meta.url);

/** Domínio `backoffice` (spec 004): trilha de auditoria e feature flags, em `koovela_platform`. */
export const domainModule: DomainModule = {
  name,
  database: 'koovela_platform',
  hasOutbox: true,
};
