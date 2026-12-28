import { Redis } from 'ioredis';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { globalKey } from '@koovela/platform-tenancy';
import { startRedis, type StartedRedisContainer } from '@koovela/testing/containers';
import { otpCommand } from '../../../../tools/koovela-cli/src/commands/otp.ts';

let container: StartedRedisContainer;
let redis: Redis;
beforeAll(async () => {
  container = await startRedis();
  redis = new Redis(container.getConnectionUrl());
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await redis?.quit();
  await container?.stop();
});

const PHONE = '+5511900000001';
const link = 'Studio Sol: gerencie em https://app-dev.koovela.com/a/abc';

async function senders(env: Record<string, string>) {
  vi.resetModules();
  // O MySQL só é usado ao entregar; aqui basta a configuração.
  const mysql = { MYSQL_HOST: 'db', MYSQL_PORT: '3306', MYSQL_USER_NOTIFICATION: 'svc_notification', MYSQL_PASSWORD_NOTIFICATION: 'pw' };
  for (const [k, v] of Object.entries({ ...mysql, REDIS_URL: container.getConnectionUrl(), EMAIL_PROVIDER: 'fake', SMS_PRIMARY: 'fake', ...env })) vi.stubEnv(k, v);
  const { deliveryFromConfig } = await import('../wiring.ts');
  return { senders: deliveryFromConfig().senders, close: async () => (await (await import('../redis.ts')).sharedRedis()).quit() };
}

it('D6: no dev, o aviso simulado fica guardado por 1 hora e o comando mostra o link, sem esconder o código', async () => {
  const dev = await senders({ KOOVELA_ENV: 'dev' });
  await redis.lpush(globalKey('sms:fake', PHONE), JSON.stringify({ body: 'Koovela: seu código é 482913.' }));
  for (let i = 0; i < 12; i++) await dev.senders.sms!.send({ to: PHONE, body: `${link}${i}`, ref: `r${i}` });
  await dev.close();

  const out = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const read = async (args: readonly string[]) => String((await redis.call(args[0]!, ...args.slice(1))) ?? '');
  expect(await otpCommand(['aviso', '11 90000-0001'], read)).toBe(0);
  expect(out).toHaveBeenLastCalledWith(`${link}11`);
  expect(await otpCommand(['last', PHONE], read)).toBe(0);
  expect(out).toHaveBeenLastCalledWith('482913');
  expect(await redis.llen(globalKey('sms:fake:aviso', PHONE))).toBe(10);
  expect(await redis.ttl(globalKey('sms:fake:aviso', PHONE))).toBeGreaterThan(3_500);
});

it('em produção o provedor falso não existe, e o provedor real nunca grava o texto', async () => {
  expect((await senders({ KOOVELA_ENV: 'production' })).senders.sms).toBeUndefined();
  await redis.flushall();
  const real = await senders({ KOOVELA_ENV: 'dev', SMS_PRIMARY: 'generic-http', SMS_HTTP_URL: 'https://sms.example.test', SMS_HTTP_TOKEN: 't'.repeat(8) });
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ id: 'm1' }), { status: 200, headers: { 'content-type': 'application/json' } }));
  await real.senders.sms!.send({ to: PHONE, body: link, ref: 'r' }).catch(() => undefined);
  vi.unstubAllGlobals();
  expect(await redis.keys('*')).toEqual([]);
});
