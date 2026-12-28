import type { DomainModule } from '@koovela/platform-runtime';
import { expirePendingCareConsentsJob } from './care-notes/consent/consent.ts';
import { careNotesEnabled } from './care-notes/release-flag.ts';
import { DOMAIN } from './domain.ts';
import { identityConsumer } from './events/identity.ts';
import { paymentsConsumer } from './events/payments.ts';
import { recordsConsumers } from './events/records.ts';
import { schedulingConsumer } from './events/scheduling.ts';
import { workforceConsumer } from './events/workforce.ts';
import { engagementPlugin } from './plugin.ts';
import { recordContactsJob } from './records/contacts.ts';
import { reviewsEnabled } from './release-flag.ts';
import { tenantOutboxRelay } from './reviews/events.ts';
import { moderationQueueJob } from './reviews/moderation/queue.ts';
import { syncRatingSummaryJob } from './reviews/projections/summary.ts';
import { publishReviewsJob, rebuildRatingsJob } from './reviews/publish/publish.ts';
import { reviewRequestsJob } from './reviews/submit/requests.ts';
import { sharedSpaces } from './tenant-db.ts';
import { portsFromConfig } from './wiring.ts';

export { DOMAIN } from './domain.ts';
export { engagementPlugin } from './plugin.ts';

export const domainModule: DomainModule = {
  name: DOMAIN,
  database: 'koovela_platform',
  plugin: engagementPlugin,
  // Global: só a trilha das mudanças nos termos; o resto sai do outbox de cada tenant.
  hasOutbox: true,
  extraRelay: tenantOutboxRelay(),
  consumers: [
    schedulingConsumer(sharedSpaces, { careNotesEnabled, carePorts: portsFromConfig }),
    workforceConsumer(sharedSpaces),
    paymentsConsumer(sharedSpaces),
    identityConsumer(sharedSpaces),
    ...recordsConsumers(sharedSpaces),
  ],
  jobs: [
    reviewRequestsJob({ spaces: sharedSpaces, enabled: reviewsEnabled }),
    publishReviewsJob({ spaces: sharedSpaces }),
    rebuildRatingsJob({ spaces: sharedSpaces }),
    moderationQueueJob({ spaces: sharedSpaces }),
    syncRatingSummaryJob({ spaces: sharedSpaces, enabled: reviewsEnabled, storefront: portsFromConfig }),
    expirePendingCareConsentsJob({ spaces: sharedSpaces }),
    recordContactsJob({ spaces: sharedSpaces, enabled: careNotesEnabled, ports: portsFromConfig }),
  ],
};
