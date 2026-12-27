import type { DomainModule } from '@koovela/platform-runtime';
import { DOMAIN } from './domain.ts';
import { schedulingConsumer } from './events/scheduling.ts';
import { engagementPlugin } from './plugin.ts';
import { reviewsEnabled } from './release-flag.ts';
import { tenantOutboxRelay } from './reviews/events.ts';
import { reviewRequestsJob } from './reviews/submit/requests.ts';
import { sharedSpaces } from './tenant-db.ts';

export { DOMAIN } from './domain.ts';
export { engagementPlugin } from './plugin.ts';

export const domainModule: DomainModule = {
  name: DOMAIN,
  database: 'koovela_platform',
  plugin: engagementPlugin,
  hasOutbox: false,
  extraRelay: tenantOutboxRelay(),
  consumers: [schedulingConsumer(sharedSpaces)],
  jobs: [reviewRequestsJob({ spaces: sharedSpaces, enabled: reviewsEnabled })],
};
