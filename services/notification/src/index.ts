import type { DomainModule } from '@koovela/platform-runtime';
import { DOMAIN } from './domain.ts';
import { notificationPlugin } from './plugin.ts';

export { notificationPlugin } from './plugin.ts';
export { DOMAIN } from './domain.ts';

export const domainModule: DomainModule = {
  name: DOMAIN,
  database: 'koovela_platform',
  plugin: notificationPlugin,
  hasOutbox: false,
};
