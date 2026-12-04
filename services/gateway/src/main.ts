import { Redis } from 'ioredis';
import { domainDbCredentials, keys, loadConfig } from '@koovela/platform-config';
import { initSentry } from '@koovela/platform-errors';
import { createLogger } from '@koovela/platform-logger';
import { startOtel } from '@koovela/platform-otel';
import { currentContext } from '@koovela/platform-tenant-context';
import { buildGateway } from './app.ts';
import { authorizer, coreAuthzDeps } from './plugins/authz.ts';
import { slugLookup } from './slugs.ts';
import { coreProbe, mysqlProbe, rabbitProbe, redisProbe } from './probes.ts';
import { termsGate } from './plugins/terms-gate.ts';
import { EDGE_POLL_MS, redisLastUse, redisSnapshotSource, ServerFlags } from '@koovela/platform-flags';

const cfg = loadConfig();
startOtel({ service: 'gateway', version: cfg.KOOVELA_VERSION, endpoint: cfg.OTEL_EXPORTER_OTLP_ENDPOINT });
initSentry({ dsn: cfg.SENTRY_DSN, service: 'gateway', version: cfg.KOOVELA_VERSION, env: cfg.KOOVELA_ENV });
const secretKeys = Object.entries(keys).filter(([, s]) => 'secret' in s && s.secret).map(([k]) => k);
const logger = createLogger({ service: 'gateway', level: cfg.LOG_LEVEL, secretKeys, context: currentContext });
const redis = new Redis(cfg.REDIS_URL, { lazyConnect: false, maxRetriesPerRequest: 2, enableOfflineQueue: false });
const db = domainDbCredentials('gateway');

// Spec 004 (T036): snapshot das flags lido do Redis a cada 5 s; a borda responde GET /v1/flags.
const lastUse = redisLastUse(redis, String(cfg.KOOVELA_ENV));
const flags = new ServerFlags(redisSnapshotSource(redis, String(cfg.KOOVELA_ENV)), { pollMs: EDGE_POLL_MS, onUse: (key) => lastUse.mark(key) });
flags.start();

const app = await buildGateway({
  env: cfg.KOOVELA_ENV,
  version: cfg.KOOVELA_VERSION,
  corsAllowedOrigins: cfg.CORS_ALLOWED_ORIGINS,
  rateLimit: { max: cfg.RATE_LIMIT_MAX, windowSeconds: cfg.RATE_LIMIT_WINDOW_SECONDS, redis },
  probes: [
    mysqlProbe({
      host: cfg.MYSQL_HOST,
      port: cfg.MYSQL_PORT,
      ...db,
      ssl: cfg.KOOVELA_ENV === 'staging' || cfg.KOOVELA_ENV === 'production',
    }),
    redisProbe(redis),
    rabbitProbe(cfg.RABBITMQ_URL),
    coreProbe(cfg.CORE_URL),
  ],
  logger,
  authn: {
    // JWKS do identity pela rede interna (o core responde em /v1/internal/identity/jwks).
    jwks: async () => {
      const res = await fetch(new URL('/v1/internal/identity/jwks', cfg.CORE_URL));
      if (!res.ok) throw new Error(`JWKS indisponível (${res.status})`);
      return (await res.json()) as { keys: [] };
    },
    revoked: redis,
  },
  tenants: { lookupSlug: slugLookup(redis) },
  flags,
  core: {
    coreUrl: cfg.CORE_URL,
    gatewayToken: cfg.GATEWAY_SERVICE_TOKEN,
    authorize: authorizer(coreAuthzDeps({ coreUrl: cfg.CORE_URL, gatewayToken: cfg.GATEWAY_SERVICE_TOKEN, redis })),
    termsGate: termsGate({ coreUrl: cfg.CORE_URL, gatewayToken: cfg.GATEWAY_SERVICE_TOKEN, redis }),
  },
  admin: {
    coreUrl: cfg.CORE_URL,
    gatewayToken: cfg.GATEWAY_SERVICE_TOKEN,
    authorize: authorizer(coreAuthzDeps({ coreUrl: cfg.CORE_URL, gatewayToken: cfg.GATEWAY_SERVICE_TOKEN, redis })),
    serviceToken: cfg.TENANCY_SERVICE_TOKEN,
    access: cfg.CF_ACCESS_TEAM_DOMAIN && cfg.CF_ACCESS_ADMIN_AUD ? { teamDomain: cfg.CF_ACCESS_TEAM_DOMAIN, audience: cfg.CF_ACCESS_ADMIN_AUD, requiredGroup: cfg.CF_ACCESS_SRE_GROUP } : undefined,
  },
});

const shutdown = async () => {
  flags.stop();
  await app.close();
  redis.disconnect();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
await app.listen({ host: '0.0.0.0', port: cfg.HTTP_PORT });
