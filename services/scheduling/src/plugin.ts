import type { FastifyInstance } from 'fastify';
import fp from 'fastify-plugin';
import type { Redis } from 'ioredis';
import type { Kysely } from 'kysely';
import { loadKeys } from '@koovela/platform-config';
import { redisFreeTimeCache, type FreeTimeCache } from './cache/free-time-cache.ts';
import { defaultPorts, type SchedulingPorts } from './clients/index.ts';
import type { SchedulingGlobalDb } from './db.ts';
import { schedulingRoutes } from './http/routes.ts';
import { sharedRedis } from './redis.ts';
import { releaseFromSnapshot } from './release-flag.ts';
import { sharedSpaces, type SchedulingSpaces } from './tenant-db.ts';

export interface SchedulingPluginOptions {
  readonly db?: Kysely<SchedulingGlobalDb> | undefined;
  readonly spaces?: SchedulingSpaces | undefined;
  readonly ports?: Partial<SchedulingPorts> | undefined;
  readonly redis?: (() => Promise<Redis | null>) | undefined;
  readonly cache?: FreeTimeCache | undefined;
  readonly gatewayToken?: string | undefined;
  readonly serviceToken?: string | undefined;
  readonly releaseOn?: ((ctx: { readonly tenantId?: string | undefined }) => boolean) | undefined;
  readonly now?: (() => Date) | undefined;
  readonly failAfterStepIndex?: number | undefined;
}

type Cfg = Record<string, string | number | boolean | undefined>;
let cfg: Cfg | undefined;
const config = (): Cfg =>
  (cfg ??= loadKeys([
    'CORE_URL',
    'GATEWAY_SERVICE_TOKEN',
    'TENANCY_SERVICE_TOKEN',
    'CATALOG_SERVICE_TOKEN',
    'WORKFORCE_SERVICE_TOKEN',
    'SCHEDULING_SERVICE_TOKEN',
  ]) as Cfg);

export const schedulingPlugin = fp(
  async (app: FastifyInstance, opts: SchedulingPluginOptions) => {
    const spaces = opts.spaces ?? sharedSpaces();
    const getRedis = opts.redis ?? (() => sharedRedis().catch(() => null));
    const cache = opts.cache ?? redisFreeTimeCache(getRedis);
    const basePorts = defaultPorts({
      coreBaseUrl: String(config().CORE_URL ?? 'http://127.0.0.1:8080'),
      tenancyToken: () => config().TENANCY_SERVICE_TOKEN as string | undefined,
      catalogToken: () => config().CATALOG_SERVICE_TOKEN as string | undefined,
      workforceToken: () => config().WORKFORCE_SERVICE_TOKEN as string | undefined,
    });
    const ports: SchedulingPorts = {
      tenancy: opts.ports?.tenancy ?? basePorts.tenancy,
      catalog: opts.ports?.catalog ?? basePorts.catalog,
      workforce: opts.ports?.workforce ?? basePorts.workforce,
      subjectDuration: opts.ports?.subjectDuration ?? basePorts.subjectDuration,
    };

    await app.register(schedulingRoutes, {
      spaces,
      ports,
      getRedis,
      cache,
      gatewayToken: () => opts.gatewayToken ?? (config().GATEWAY_SERVICE_TOKEN as string | undefined),
      serviceToken: () => opts.serviceToken ?? (config().SCHEDULING_SERVICE_TOKEN as string | undefined),
      releaseOn: opts.releaseOn ?? releaseFromSnapshot(),
      now: opts.now,
      failAfterStepIndex: opts.failAfterStepIndex,
    });
  },
  { name: 'koovela-scheduling', fastify: '5.x' },
);
