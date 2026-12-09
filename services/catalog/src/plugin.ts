import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { Kysely } from 'kysely';
import { loadKeys } from '@koovela/platform-config';
import { s3Store, type ObjectStore } from '@koovela/platform-media';
import { httpTenancyFallback, type TenancyFallback } from './business-ref.ts';
import type { CatalogGlobalDb } from './db.ts';
import { branchRoutes } from './http/branches.ts';
import { comboRoutes } from './http/combos.ts';
import { internalRoutes } from './http/internal.ts';
import { packageRoutes } from './http/packages.ts';
import { problemHandler } from './http/problem.ts';
import { publicRoutes } from './http/public.ts';
import { serviceRoutes } from './http/services.ts';
import type { InternalCache } from './internal/resolve.ts';
import { recordPublicPurge } from './metrics.ts';
import { sharedRedis } from './redis.ts';
import { releaseFromSnapshot } from './release-flag.ts';
import type { Purger } from './services/services.ts';
import { sharedSpaces, type CatalogSpaces } from './tenant-db.ts';

export interface CatalogPluginOptions {
  readonly db: Kysely<CatalogGlobalDb>;
  readonly spaces?: CatalogSpaces | undefined;
  readonly gatewayToken?: string | undefined;
  readonly serviceToken?: string | undefined;
  readonly releaseOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
  readonly store?: ObjectStore | undefined;
  readonly cdnBaseUrl?: string | undefined;
  readonly maxBytes?: number | undefined;
  readonly purge?: Purger | undefined;
  readonly cache?: InternalCache | false | undefined;
  readonly fallback?: TenancyFallback | undefined;
}

type Cfg = Record<string, string | number | boolean | undefined>;
let cfg: Cfg | undefined;
const config = (): Cfg =>
  (cfg ??= loadKeys([
    'CORE_URL',
    'TENANCY_SERVICE_TOKEN',
    'GATEWAY_SERVICE_TOKEN',
    'CATALOG_SERVICE_TOKEN',
    'CLOUDFLARE_PURGE_TOKEN',
    'CLOUDFLARE_ZONE_ID',
    'CDN_BASE_URL',
    'MEDIA_MAX_BYTES',
    'MEDIA_S3_ENDPOINT',
    'MEDIA_BUCKET',
    'MEDIA_S3_KEY_ID',
    'MEDIA_S3_SECRET',
  ]) as Cfg);

function cloudflarePurger(token?: string, zoneId?: string): Purger {
  return async (urls) => {
    if (!token || !zoneId || urls.length === 0) {
      recordPublicPurge('skipped');
      return;
    }
    try {
      const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ files: [...urls] }),
      });
      recordPublicPurge(res.ok ? 'ok' : 'error');
    } catch {
      recordPublicPurge('error');
    }
  };
}

/**
 * Plugin Fastify do domínio `catalog` carregado pelo runtime `core` (D44; spec 006).
 */
export const catalogPlugin = fp(
  async (app: FastifyInstance, opts: CatalogPluginOptions) => {
    const spaces = opts.spaces ?? sharedSpaces();
    const gw = () => opts.gatewayToken ?? (config().GATEWAY_SERVICE_TOKEN as string | undefined);
    const svcTok = () => opts.serviceToken ?? (config().CATALOG_SERVICE_TOKEN as string | undefined);
    const releaseOn = opts.releaseOn ?? (opts.gatewayToken === undefined ? releaseFromSnapshot() : undefined);

    const cache: InternalCache | undefined =
      opts.cache === false
        ? undefined
        : (opts.cache ?? {
            get: async (k) => (await sharedRedis()).get(k),
            set: async (k, v, ttl) => (await sharedRedis()).set(k, v, 'EX', ttl),
          });

    let purge = opts.purge;
    let store = opts.store;
    let cdnBaseUrl = opts.cdnBaseUrl;
    let maxBytes = opts.maxBytes;
    let fallback = opts.fallback;
    if (opts.gatewayToken === undefined) {
      const c = config();
      purge ??= cloudflarePurger(c.CLOUDFLARE_PURGE_TOKEN as string | undefined, c.CLOUDFLARE_ZONE_ID as string | undefined);
      store ??= s3Store({
        endpoint: c.MEDIA_S3_ENDPOINT as string | undefined,
        bucket: String(c.MEDIA_BUCKET),
        accessKeyId: c.MEDIA_S3_KEY_ID as string | undefined,
        secretAccessKey: c.MEDIA_S3_SECRET as string | undefined,
      });
      cdnBaseUrl ??= String(c.CDN_BASE_URL);
      maxBytes ??= Number(c.MEDIA_MAX_BYTES);
      fallback ??= httpTenancyFallback({
        baseUrl: String(c.CORE_URL ?? 'http://127.0.0.1:8080'),
        token: () => config().TENANCY_SERVICE_TOKEN as string | undefined,
      });
    }

    await app.register(async (scoped) => {
      problemHandler(scoped);
      serviceRoutes(scoped, { spaces, gatewayToken: gw, releaseOn, store, cdnBaseUrl, maxBytes, purge, fallback });
      branchRoutes(scoped, { spaces, gatewayToken: gw, releaseOn, purge, fallback });
      comboRoutes(scoped, { spaces, gatewayToken: gw, releaseOn, purge, fallback });
      packageRoutes(scoped, { spaces, gatewayToken: gw, releaseOn, purge, fallback });
      publicRoutes(scoped, { spaces, gatewayToken: gw, releaseOn, fallback });
      internalRoutes(scoped, { spaces, serviceToken: svcTok, cache });
    });
  },
  { name: 'koovela-catalog', fastify: '5.x' },
);
