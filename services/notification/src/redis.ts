import type { Redis } from 'ioredis';
import { loadKeys } from '@koovela/platform-config';

let client: Promise<Redis> | undefined;
/** Conexão aberta no primeiro uso. */
export function sharedRedis(): Promise<Redis> {
  client ??= import('ioredis').then(({ Redis: R }) => new R(loadKeys(['REDIS_URL']).REDIS_URL, { lazyConnect: false, maxRetriesPerRequest: 3 }));
  return client;
}
