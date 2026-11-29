import type { Redis } from 'ioredis';
import type { FakeSmsSink } from '@koovela/platform-sms';
import { globalKey } from '@koovela/platform-tenancy';

/**
 * Onde o SMS `fake` fica no ambiente local (spec 003, T020): as 10 últimas mensagens por celular, por
 * 1 hora, em `sms:fake:<E.164>`, para `pnpm koovela otp last <celular>`. Só existe com SMS_PRIMARY=fake.
 */
export function redisFakeSink(redis: Pick<Redis, 'lpush' | 'ltrim' | 'expire'>): FakeSmsSink {
  return {
    async record(msg) {
      await redis.lpush(globalKey('sms:fake', msg.to), JSON.stringify({ body: msg.body, ref: msg.ref, at: new Date().toISOString() }));
      await redis.ltrim(globalKey('sms:fake', msg.to), 0, 9);
      await redis.expire(globalKey('sms:fake', msg.to), 3600);
    },
  };
}
