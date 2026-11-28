import { piiGuardPlugin } from '@koovela/platform-crypto';
import type { DomainModule } from '@koovela/platform-runtime';
import { PII_COLUMNS } from './db.ts';
import { DOMAIN as name } from './domain.ts';
import { otpSendConsumer } from './otp/send-worker.ts';
import { identityPlugin as plugin } from './plugin.ts';
import { emailSendConsumer } from './consumer/email-worker.ts';
import { cryptoFor, emailFromConfig, smsFromConfig, webLinksFromConfig } from './wiring.ts';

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
  consumers: [otpSendConsumer({ crypto: cryptoFor, sms: smsFromConfig }), emailSendConsumer({ crypto: cryptoFor, email: emailFromConfig, links: webLinksFromConfig })],
};
