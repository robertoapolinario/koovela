import type { Kysely } from 'kysely';
import { Redis } from 'ioredis';
import { loadKeys } from '@koovela/platform-config';
import { hmacKeysFrom, kekFrom } from '@koovela/platform-crypto';
import { fakeEmail, mailpitEmail, resendEmail, type EmailLog, type EmailSender } from '@koovela/platform-email';
import { failoverSms, fakeSms, genericHttpSms, type SmsProvider } from '@koovela/platform-sms';
import { openIdentityCrypto, type IdentityCrypto } from './crypto.ts';
import type { IdentityDb } from './db.ts';
import type { SmsBudgetSource } from './metrics.ts';
import { redisFakeSink } from './otp/fake-sink.ts';
import { hibpCheck, type BreachCheck } from './staff/password.ts';
import type { RelyingParty } from './staff/webauthn.ts';
import { cloudflareTurnstile, redisRateStore, type LimitDeps, type TurnstileVerifier } from './otp/rate-limit.ts';
import { signingKeyFrom, type SigningKey } from './sessions/tokens.ts';

/**
 * Dependências do `identity` montadas da configuração (spec 003), uma vez por processo: Redis (limites
 * do OTP, revogação, SMS fake), cifra, chave de assinatura, Turnstile e SMS. Os testes passam as
 * dependências direto no plugin e no consumidor.
 */
const KEYS = [
  'KOOVELA_ENV', 'REDIS_URL', 'CRYPTO_KEK_REF', 'CRYPTO_KEK_LOCAL', 'HMAC_KEY_PHONE', 'HMAC_KEY_EMAIL', 'HMAC_KEY_CPF', 'HMAC_KEY_OTP',
  'IDENTITY_SERVICE_TOKEN', 'HIBP_ENABLED', 'GATEWAY_SERVICE_TOKEN', 'EMAIL_PROVIDER', 'RESEND_API_KEY', 'JWT_SIGNING_KEY_REF', 'JWT_KID', 'TURNSTILE_SECRET', 'SMS_PRIMARY', 'SMS_FALLBACK', 'SMS_HTTP_URL', 'SMS_HTTP_TOKEN', 'SMS_WEBHOOK_SECRET', 'OTP_SMS_DAILY_BUDGET_CENTS', 'OTP_SMS_UNIT_COST_CENTS',
] as const;
let cached: ReturnType<typeof load> | undefined;
const load = () => loadKeys([...KEYS]);
const config = () => (cached ??= load());

let redis: Redis | undefined;
export function sharedRedis(): Redis {
  redis ??= new Redis(String(config().REDIS_URL), { maxRetriesPerRequest: 2 });
  return redis;
}

const cryptoCache = new WeakMap<object, Promise<IdentityCrypto>>();
export function cryptoFor(db: Kysely<IdentityDb>): Promise<IdentityCrypto> {
  let c = cryptoCache.get(db);
  if (!c) {
    const cfg = config();
    c = openIdentityCrypto(db, kekFrom({ CRYPTO_KEK_REF: cfg.CRYPTO_KEK_REF, CRYPTO_KEK_LOCAL: cfg.CRYPTO_KEK_LOCAL, KOOVELA_ENV: String(cfg.KOOVELA_ENV) }), hmacKeysFrom(cfg));
    c.catch(() => cryptoCache.delete(db));
    cryptoCache.set(db, c);
  }
  return c;
}

export function signingKeysFromConfig(): SigningKey[] {
  const cfg = config();
  if (!cfg.JWT_SIGNING_KEY_REF) throw new Error('JWT_SIGNING_KEY_REF ausente');
  return [signingKeyFrom(cfg.JWT_SIGNING_KEY_REF, String(cfg.JWT_KID))];
}

/** Sem segredo: em local/test aceita (dev sem Cloudflare); fora disso, recusa (falha fechada). */
export function turnstileFromConfig(): TurnstileVerifier {
  const cfg = config();
  if (cfg.TURNSTILE_SECRET) return cloudflareTurnstile(cfg.TURNSTILE_SECRET);
  const open = ['local', 'test'].includes(String(cfg.KOOVELA_ENV));
  return async () => open;
}

export const limitsFromConfig = (): LimitDeps => ({ store: redisRateStore(sharedRedis()), turnstile: turnstileFromConfig() });

export const smsBudgetFromConfig = (): SmsBudgetSource => ({
  dailyBudget: async () => BigInt(config().OTP_SMS_DAILY_BUDGET_CENTS),
  unitCost: async () => BigInt(config().OTP_SMS_UNIT_COST_CENTS),
});

export const gatewayTokenFromConfig = (): string | undefined => config().GATEWAY_SERVICE_TOKEN;

/** Bases das webs para os links de e-mail (domínios canônicos da constituição, seção 3). */
export function webLinksFromConfig(): { consumer: string; staff: string; admin: string } {
  const env = String(config().KOOVELA_ENV);
  if (env === 'production') return { consumer: 'https://app.koovela.com', staff: 'https://painel.koovela.com', admin: 'https://admin.koovela.com' };
  if (env === 'staging') return { consumer: 'https://app-stg.koovela.com', staff: 'https://painel-stg.koovela.com', admin: 'https://admin-stg.koovela.com' };
  return { consumer: 'http://app.koovela.localhost', staff: 'http://painel.koovela.localhost', admin: 'http://admin.koovela.localhost' };
}

let email: EmailSender | undefined;
export function emailFromConfig(): EmailSender {
  if (email) return email;
  const cfg = config();
  const log: EmailLog = (e) => console.warn(JSON.stringify({ msg: 'email', ...e }));
  if (cfg.EMAIL_PROVIDER === 'resend') {
    if (!cfg.RESEND_API_KEY) throw new Error('EMAIL_PROVIDER=resend sem RESEND_API_KEY');
    email = resendEmail({ apiKey: cfg.RESEND_API_KEY, log });
  } else if (cfg.EMAIL_PROVIDER === 'mailpit') email = mailpitEmail({ log });
  else email = fakeEmail();
  return email;
}

/** Relying party do WebAuthn: o domínio registrável do ambiente; origens do painel e do back-office. */
export function rpFromConfig(): RelyingParty {
  const env = String(config().KOOVELA_ENV);
  if (env === 'production') return { id: 'koovela.com', name: 'Koovela', origins: ['https://painel.koovela.com', 'https://admin.koovela.com'] };
  if (env === 'staging') return { id: 'koovela.com', name: 'Koovela', origins: ['https://painel-stg.koovela.com', 'https://admin-stg.koovela.com'] };
  return { id: 'koovela.localhost', name: 'Koovela', origins: ['http://painel.koovela.localhost', 'http://admin.koovela.localhost'] };
}

export const breachFromConfig = (): BreachCheck => hibpCheck({ enabled: Boolean(config().HIBP_ENABLED) });

export const serviceTokenFromConfig = (): string | undefined => config().IDENTITY_SERVICE_TOKEN;

export const webhookSecretFromConfig = (): string | undefined => config().SMS_WEBHOOK_SECRET;

let sms: SmsProvider | undefined;
export function smsFromConfig(): SmsProvider {
  if (sms) return sms;
  const cfg = config();
  const make = (name: string | undefined): SmsProvider | undefined => {
    if (name === 'fake') return fakeSms(redisFakeSink(sharedRedis()));
    if (name === 'generic-http') {
      if (!cfg.SMS_HTTP_URL || !cfg.SMS_HTTP_TOKEN) throw new Error('SMS generic-http sem SMS_HTTP_URL/SMS_HTTP_TOKEN');
      return genericHttpSms({ url: cfg.SMS_HTTP_URL, token: cfg.SMS_HTTP_TOKEN });
    }
    return undefined;
  };
  const primary = make(String(cfg.SMS_PRIMARY)) as SmsProvider;
  // Só metadados no log (provedor, ref, sucesso): nunca o número nem o texto.
  sms = failoverSms(primary, make(cfg.SMS_FALLBACK), (e) => console.warn(JSON.stringify({ msg: 'sms', ...e })));
  return sms;
}
