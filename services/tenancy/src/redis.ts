import type { Redis } from 'ioredis';
import { loadKeys } from '@koovela/platform-config';

/** Redis do ambiente (REDIS_URL) para o `tenancy`, aberto no primeiro uso. */
let client: Promise<Redis> | undefined;
export function sharedRedis(): Promise<Redis> {
  client ??= import('ioredis').then(({ Redis: R }) => new R(loadKeys(['REDIS_URL']).REDIS_URL, { lazyConnect: false, maxRetriesPerRequest: 3 }));
  return client;
}
