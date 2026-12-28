import type { Redis } from 'ioredis';
import { redisFakeSink as sinkOf, type FakeSmsSink } from '@koovela/platform-sms';

/** Códigos do SMS `fake` (spec 003, T020), em `sms:fake:<E.164>`, para `pnpm koovela otp last <celular>`. */
export const redisFakeSink = (redis: Pick<Redis, 'lpush' | 'ltrim' | 'expire'>): FakeSmsSink => sinkOf(async () => redis, 'sms:fake');
