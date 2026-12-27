import type { DomainModule } from '@koovela/platform-runtime';
import { dispatchDueJob } from './dispatch/due-job.ts';
import { ownerDailyDigestJob } from './dispatch/owner-digest-job.ts';
import { DOMAIN } from './domain.ts';
import { schedulingConsumers } from './events/consumers.ts';
import { notificationPlugin } from './plugin.ts';
import { deliveryFromConfig } from './wiring.ts';

export { notificationPlugin } from './plugin.ts';
export { DOMAIN } from './domain.ts';

export const domainModule: DomainModule = {
  name: DOMAIN,
  database: 'koovela_platform',
  plugin: notificationPlugin,
  hasOutbox: false,
  consumers: schedulingConsumers(deliveryFromConfig),
  jobs: [dispatchDueJob(deliveryFromConfig), ownerDailyDigestJob()],
};
