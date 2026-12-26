import { loadKeys } from '@koovela/platform-config';
import { unsubscribeSecretFrom } from './preferences/unsubscribe.ts';

type Cfg = Readonly<Record<string, string | number | boolean | undefined>>;
let cached: Cfg | undefined;
const config = (): Cfg => (cached ??= loadKeys(['GATEWAY_SERVICE_TOKEN', 'SMS_WEBHOOK_SECRET', 'HMAC_KEY_EMAIL']) as Cfg);
const text = (v: Cfg[string]): string | undefined => (typeof v === 'string' && v ? v : undefined);

/** Sem a credencial do gateway, nenhum ator é aceito (falha fechada). */
export const gatewayTokenFromConfig = (): string | undefined => text(config().GATEWAY_SERVICE_TOKEN);

/** Sem o segredo, todo webhook é recusado (falha fechada). */
export const webhookSecretFromConfig = (): string | undefined => text(config().SMS_WEBHOOK_SECRET);

export const unsubscribeSecretFromConfig = (): string | undefined => {
  const key = text(config().HMAC_KEY_EMAIL);
  return key ? unsubscribeSecretFrom(key) : undefined;
};
