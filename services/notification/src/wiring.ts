import { loadKeys } from '@koovela/platform-config';
import { offerUnsubscribeSecret } from '@koovela/platform-crypto';
import { redisFakeSink } from '@koovela/platform-sms';
import { httpPorts, type NotificationPorts } from './clients/ports.ts';
import { httpStaff } from './clients/staff.ts';
import { sendersFrom } from './dispatch/config.ts';
import type { DeliverDeps } from './dispatch/deliver.ts';
import { sharedRedis } from './redis.ts';
import { unsubscribeSecretFrom } from './preferences/unsubscribe.ts';
import { sharedSpaces } from './tenant-db.ts';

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

export const offerUnsubscribeSecretFromConfig = (): string | undefined => {
  const key = text(config().HMAC_KEY_EMAIL);
  return key ? offerUnsubscribeSecret(key) : undefined;
};

/** Endereço público das telas do consumidor (domínios canônicos da constituição, seção 3). */
const consumerWeb = (env: string): string =>
  env === 'production' ? 'https://app.koovela.com' : env === 'dev' ? 'https://app-dev.koovela.com' : 'http://app.koovela.localhost';

/** Endereço do painel do estabelecimento (constituição, seção 3). */
const tenantWeb = (env: string): string =>
  env === 'production' ? 'https://painel.koovela.com' : env === 'dev' ? 'https://painel-dev.koovela.com' : 'http://painel.koovela.localhost';

let ports: NotificationPorts | undefined;
/** APIs internas dos outros domínios. Sem a credencial de um deles, só a leitura daquele falha. */
export function portsFromConfig(): NotificationPorts {
  if (ports) return ports;
  const cfg = loadKeys(['CORE_URL', 'IDENTITY_SERVICE_TOKEN', 'TENANCY_SERVICE_TOKEN', 'CATALOG_SERVICE_TOKEN', 'SCHEDULING_SERVICE_TOKEN', 'WORKFORCE_SERVICE_TOKEN', 'ENGAGEMENT_SERVICE_TOKEN']);
  ports = httpPorts({
    baseUrl: cfg.CORE_URL,
    tokens: { identity: cfg.IDENTITY_SERVICE_TOKEN, tenancy: cfg.TENANCY_SERVICE_TOKEN, catalog: cfg.CATALOG_SERVICE_TOKEN, scheduling: cfg.SCHEDULING_SERVICE_TOKEN, workforce: cfg.WORKFORCE_SERVICE_TOKEN, engagement: cfg.ENGAGEMENT_SERVICE_TOKEN },
  });
  return ports;
}

/** Avisos do SMS `fake`, separados dos códigos (`sms:fake`), para um não esconder o outro. */
export const NOTICE_SMS_PREFIX = 'sms:fake:aviso';

let delivery: DeliverDeps | undefined;
/** Dependências do envio. Montadas no primeiro uso: provedor declarado sem credencial falha ali, e o aviso fica na fila. */
export function deliveryFromConfig(): DeliverDeps {
  if (delivery) return delivery;
  const cfg = loadKeys([
    'KOOVELA_ENV', 'MANAGE_LINK_BASE_URL', 'EMAIL_PROVIDER', 'RESEND_API_KEY', 'SMS_PRIMARY', 'SMS_FALLBACK', 'SMS_HTTP_URL', 'SMS_HTTP_TOKEN',
    'CORE_URL', 'IDENTITY_SERVICE_TOKEN', 'WORKFORCE_SERVICE_TOKEN', 'EXPO_ACCESS_TOKEN', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY',
  ]);
  const env = String(cfg.KOOVELA_ENV);
  const web = consumerWeb(env);
  const panel = tenantWeb(env);
  delivery = {
    spaces: sharedSpaces(),
    ports: portsFromConfig(),
    staff: httpStaff({ baseUrl: cfg.CORE_URL, tokens: { identity: cfg.IDENTITY_SERVICE_TOKEN, workforce: cfg.WORKFORCE_SERVICE_TOKEN } }),
    senders: sendersFrom({ ...cfg, KOOVELA_ENV: env }, redisFakeSink(sharedRedis, NOTICE_SMS_PREFIX)),
    links: { manage: cfg.MANAGE_LINK_BASE_URL.replace(/\/$/, ''), series: `${web}/series`, review: `${web}/avaliar`, offer: `${web}/oferta`, offerUnsubscribe: `${web}/perfil/notificacoes?sair=`, careConsent: `${web}/a/consentimento`, staffClients: `${panel}/clients`, staffUsage: `${panel}/settings/notifications/usage`, staffReviews: { manager: `${panel}/reviews`, professional: `${panel}/pro/profile/reviews` } },
    unsubscribeSecret: unsubscribeSecretFromConfig(),
    offerUnsubscribeSecret: offerUnsubscribeSecretFromConfig(),
  };
  return delivery;
}
