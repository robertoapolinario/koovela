import { piiGuardPlugin } from '@koovela/platform-crypto';
import type { DomainModule } from '@koovela/platform-runtime';
import { PII_COLUMNS } from './db.ts';
import { DOMAIN as name } from './domain.ts';
import { otpSendConsumer } from './otp/send-worker.ts';
import { identityPlugin as plugin } from './plugin.ts';
import { emailSendConsumer } from './consumer/email-worker.ts';
import { tenantStateConsumer } from './support-sessions/consumers.ts';
import { onboardingReadyConsumer } from './team/onboarding-ready.ts';
import { expireSupportSessions } from './support-sessions/sessions.ts';
import type { IdentityDb } from './db.ts';
import type { Kysely } from 'kysely';
import { globalKey } from '@koovela/platform-tenancy';
import { cryptoFor, emailFromConfig, sharedRedis, signingKeysFromConfig, smsFromConfig, webLinksFromConfig } from './wiring.ts';

export * from './domain.ts';
export { identityPlugin } from './plugin.ts';
export const migrationsDir = new URL('../migrations/', import.meta.url);

export const domainModule: DomainModule = {
  name,
  // Espaço global de dono único (research R1; 002 `global_space`).
  database: 'koovela_identity',
  plugin,
  hasOutbox: true,
  // Nenhum campo 🔒 vai em claro ao banco (T008; CONST IV).
  dbPlugins: [piiGuardPlugin(PII_COLUMNS)],
  // Envio do SMS do OTP no `workers` (T028).
  // Sessão de suporte em tenant suspenso fica só leitura (T072).
  consumers: [otpSendConsumer({ crypto: cryptoFor, sms: smsFromConfig }), emailSendConsumer({ crypto: cryptoFor, email: emailFromConfig, links: webLinksFromConfig }), tenantStateConsumer(), onboardingReadyConsumer({ crypto: cryptoFor })],
  // Expiração das sessões de suporte (T072): a cada minuto, com a trava do `workers`.
  jobs: [
    {
      name: 'support-session-expiry',
      everyMs: 60_000,
      run: async (db: Kysely<IdentityDb>) =>
        expireSupportSessions({
          db,
          crypto: await cryptoFor(db),
          key: signingKeysFromConfig()[0] as never,
          revoked: sharedRedis(),
          dropCache: async (keys) => {
            for (const k of keys) await sharedRedis().unlink(globalKey(k));
          },
        }),
    },
  ],
};
