import type { DomainModule } from '@koovela/platform-runtime';
import { dispatchDueJob } from './dispatch/due-job.ts';
import { ownerDailyDigestJob } from './dispatch/owner-digest-job.ts';
import { DOMAIN } from './domain.ts';
import { chargebackConsumer } from './events/chargeback.ts';
import { schedulingConsumers } from './events/consumers.ts';
import { expiringSoonConsumer } from './events/expiring-soon.ts';
import { staffAppointmentsConsumer } from './events/staff-appointments.ts';
import { notificationPlugin } from './plugin.ts';
import { retentionJob } from './retention/purge-job.ts';
import { sharedSpaces } from './tenant-db.ts';
import { deliveryFromConfig } from './wiring.ts';

export { notificationPlugin } from './plugin.ts';
export { DOMAIN } from './domain.ts';

export const domainModule: DomainModule = {
  name: DOMAIN,
  database: 'koovela_platform',
  plugin: notificationPlugin,
  hasOutbox: false,
  consumers: [
    ...schedulingConsumers(deliveryFromConfig),
    expiringSoonConsumer(sharedSpaces),
    staffAppointmentsConsumer(deliveryFromConfig),
    chargebackConsumer(deliveryFromConfig),
  ],
  jobs: [dispatchDueJob(deliveryFromConfig), ownerDailyDigestJob(deliveryFromConfig), retentionJob(sharedSpaces)],
};
