import type { DomainModule } from '@koovela/platform-runtime';
import { DOMAIN as name } from './domain.ts';
import { identityPlugin as plugin } from './plugin.ts';

export * from './domain.ts';
export { identityPlugin } from './plugin.ts';
export const migrationsDir = new URL('../migrations/', import.meta.url);

export const domainModule: DomainModule = {
  name,
  // Espaço global de dono único (research R1; 002 `global_space`).
  database: 'koovela_identity',
  plugin,
  hasOutbox: true,
};
