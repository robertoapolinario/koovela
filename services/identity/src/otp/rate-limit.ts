import type { Redis } from 'ioredis';
import { AppError } from '@koovela/platform-errors';
import { globalKey } from '@koovela/platform-tenancy';

/**
 * Limites do pedido de OTP (spec 003, T027; research R2; REQ-IDN-011), em janela deslizante no Redis:
 *   - 60 s entre pedidos do mesmo número;
 *   - 5 por hora e 10 por dia por número (`otp:rl:phone:{hmac}`);
 *   - 20 por hora por IP (`otp:rl:ip:{ip}`);
 *   - 30 por hora por prefixo (DDD + 4 dígitos; `otp:rl:prefix:{prefixo}`), contra bombardeio de faixa;
 *   - Cloudflare Turnstile a partir do 2º pedido da mesma origem (IP) na hora.
 * Pedido recusado não conta. Excesso → 429 `identity.otp_rate_limited` com `retry_after`.
 */
export const LIMITS = { gapMs: 60_000, perPhoneHour: 5, perPhoneDay: 10, perIpHour: 20, perPrefixHour: 30 } as const;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface RateStore {
  /** Quantos registros em `[now - windowMs, now]`, e o mais recente. */
  count(key: string, windowMs: number, now: number): Promise<{ readonly n: number; readonly last: number | undefined }>;
  add(key: string, windowMs: number, now: number): Promise<void>;
}

/** O mínimo do ioredis usado aqui. */
export type RedisLike = Pick<Redis, 'zremrangebyscore' | 'zcount' | 'zrevrangebyscore' | 'zadd' | 'pexpire'>;

export function redisRateStore(redis: RedisLike): RateStore {
  let seq = 0;
  return {
    // Limites do OTP do consumidor global: sem tenant por definição (globalKey).
    async count(key, windowMs, now) {
      await redis.zremrangebyscore(globalKey(key), '-inf', now - DAY - 1);
      const n = await redis.zcount(globalKey(key), now - windowMs, now);
      const top = await redis.zrevrangebyscore(globalKey(key), now, now - windowMs, 'WITHSCORES', 'LIMIT', 0, 1);
      return { n, last: top[1] !== undefined ? Number(top[1]) : undefined };
    },
    async add(key, windowMs, now) {
      await redis.zadd(globalKey(key), now, `${now}:${++seq}:${Math.random().toString(36).slice(2, 8)}`);
      await redis.pexpire(globalKey(key), Math.max(windowMs, DAY));
    },
  };
}

/** Para testes e dev sem Redis. */
export function memoryRateStore(): RateStore {
  const data = new Map<string, number[]>();
  return {
    async count(key, windowMs, now) {
      const xs = (data.get(key) ?? []).filter((t) => t >= now - windowMs && t <= now);
      return { n: xs.length, last: xs.length ? Math.max(...xs) : undefined };
    },
    async add(key, _w, now) {
      data.set(key, [...(data.get(key) ?? []), now]);
    },
  };
}

export type TurnstileVerifier = (token: string, ip: string) => Promise<boolean>;

/** Verificação no Cloudflare (`siteverify`). */
export function cloudflareTurnstile(secret: string, f: typeof fetch = fetch): TurnstileVerifier {
  return async (token, ip) => {
    const body = new URLSearchParams({ secret, response: token, remoteip: ip });
    const res = await f('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
    if (!res.ok) return false;
    return Boolean(((await res.json()) as { success?: boolean }).success);
  };
}

export interface LimitDeps {
  readonly store: RateStore;
  readonly turnstile: TurnstileVerifier;
}

export interface LimitInput {
  /** HMAC do celular, em hex (nunca o número). */
  readonly phoneKey: string;
  /** DDD + 4 primeiros dígitos. */
  readonly prefix: string;
  readonly ip: string;
  readonly turnstileToken?: string | undefined;
  readonly now?: number | undefined;
}

const limited = (retryAfterMs: number) => new AppError('identity.otp_rate_limited', 429, { vars: { retry_after: Math.max(1, Math.ceil(retryAfterMs / 1000)) } });

export async function checkAndRecord(deps: LimitDeps, input: LimitInput): Promise<void> {
  const now = input.now ?? Date.now();
  const keys = { phone: `otp:rl:phone:${input.phoneKey}`, ip: `otp:rl:ip:${input.ip}`, prefix: `otp:rl:prefix:${input.prefix}` };
  const ipHour = await deps.store.count(keys.ip, HOUR, now);
  if (ipHour.n >= 1) {
    if (!input.turnstileToken || !(await deps.turnstile(input.turnstileToken, input.ip))) throw new AppError('identity.turnstile_required', 400);
  }
  if (ipHour.n >= LIMITS.perIpHour) throw limited(HOUR);
  const phoneDay = await deps.store.count(keys.phone, DAY, now);
  if (phoneDay.last !== undefined && now - phoneDay.last < LIMITS.gapMs) throw limited(LIMITS.gapMs - (now - phoneDay.last));
  if (phoneDay.n >= LIMITS.perPhoneDay) throw limited(DAY);
  if ((await deps.store.count(keys.phone, HOUR, now)).n >= LIMITS.perPhoneHour) throw limited(HOUR);
  if ((await deps.store.count(keys.prefix, HOUR, now)).n >= LIMITS.perPrefixHour) throw limited(HOUR);
  await deps.store.add(keys.ip, HOUR, now);
  await deps.store.add(keys.phone, DAY, now);
  await deps.store.add(keys.prefix, HOUR, now);
}
