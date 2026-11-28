import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Redis } from 'ioredis';
import { globalKey } from '@koovela/platform-tenancy';
import { startRedis, type StartedRedisContainer } from '@koovela/testing/containers';
import { checkAndRecord, redisRateStore, type TurnstileVerifier } from './rate-limit.ts';

// T024 — limites de pedido de OTP e Turnstile a partir do 2º pedido da origem (REQ-IDN-011).
let container: StartedRedisContainer;
let redis: Redis;
beforeAll(async () => {
  container = await startRedis();
  redis = new Redis(container.getConnectionUrl());
});
afterAll(async () => {
  redis?.disconnect();
  await container?.stop();
});

const okTurnstile: TurnstileVerifier = async (token) => token === 'ok';
const MIN = 60_000;
const clock = Date.UTC(2026, 10, 28, 12);
/** `turnstile = null`: pedido sem token. */
const attempt = (phone: string, ip: string, turnstile: string | null = 'ok', now = clock) =>
  checkAndRecord({ store: redisRateStore(redis), turnstile: okTurnstile }, { phoneKey: phone, prefix: phone.slice(0, 9), ip, turnstileToken: turnstile ?? undefined, now });

describe('limites do OTP', () => {
  it('60 s entre pedidos do mesmo número', async () => {
    await attempt('+5511910000001', '198.51.100.1', null);
    await expect(attempt('+5511910000001', '198.51.100.2', 'ok', clock + 30_000)).rejects.toMatchObject({ code: 'identity.otp_rate_limited', vars: { retry_after: 30 } });
    await expect(attempt('+5511910000001', '198.51.100.3', 'ok', clock + MIN)).resolves.toBeUndefined();
  });

  it('5 por hora e 10 por dia por número', async () => {
    const p = '+5511920000002';
    for (let i = 0; i < 5; i++) await attempt(p, `198.51.101.${i}`, 'ok', clock + i * MIN);
    await expect(attempt(p, '198.51.101.9', 'ok', clock + 5 * MIN)).rejects.toMatchObject({ code: 'identity.otp_rate_limited' });
    const later = clock + 61 * MIN;
    for (let i = 0; i < 5; i++) await attempt(p, `198.51.102.${i}`, 'ok', later + i * MIN);
    await expect(attempt(p, '198.51.102.9', 'ok', later + 6 * MIN + 3_600_000)).rejects.toMatchObject({ code: 'identity.otp_rate_limited' }); // 11º no dia
  });

  it('20 por hora por IP', async () => {
    const ip = '198.51.103.7';
    for (let i = 0; i < 20; i++) await attempt(`+55119300${String(i).padStart(5, '0')}`, ip, i === 0 ? null : 'ok');
    await expect(attempt('+5511939999999', ip)).rejects.toMatchObject({ code: 'identity.otp_rate_limited' });
  });

  it('limite por prefixo (bombardeio de uma faixa de números)', async () => {
    for (let i = 0; i < 30; i++) await attempt(`+55119440${String(i).padStart(4, '0')}`, `198.51.${104 + Math.floor(i / 10)}.${i}`, 'ok');
    await expect(attempt('+5511944099999', '198.51.120.1')).rejects.toMatchObject({ code: 'identity.otp_rate_limited' });
  });

  it('Turnstile: o 1º pedido da origem dispensa; do 2º em diante exige e confere', async () => {
    const ip = '198.51.110.1';
    await attempt('+5511950000001', ip, null);
    await expect(attempt('+5511950000002', ip, null)).rejects.toMatchObject({ code: 'identity.turnstile_required', status: 400 });
    await expect(attempt('+5511950000002', ip, 'falso')).rejects.toMatchObject({ code: 'identity.turnstile_required' });
    await expect(attempt('+5511950000002', ip, 'ok')).resolves.toBeUndefined();
  });

  it('pedido recusado não conta para os limites', async () => {
    const ip = '198.51.111.1';
    await attempt('+5511960000001', ip, null);
    for (let i = 0; i < 5; i++) await expect(attempt('+5511960000002', ip, null)).rejects.toMatchObject({ code: 'identity.turnstile_required' });
    expect(await redis.zcard(globalKey('otp:rl:ip:198.51.111.1'))).toBe(1);
  });
});
