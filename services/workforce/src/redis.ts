import { Redis } from 'ioredis';
import { loadKeys } from '@koovela/platform-config';

let client: Redis | undefined;
export async function sharedRedis(): Promise<Redis> {
  if (!client) {
    const { REDIS_URL } = loadKeys(['REDIS_URL']);
    client = new Redis(String(REDIS_URL), { maxRetriesPerRequest: 2 });
  }
  return client;
}
