import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { AppError } from '@koovela/platform-errors';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { registerInternalRoutes } from './internal.ts';
import { registerPolicyRoutes } from './policy.ts';
import { problemHandler } from './problem.ts';
import { registerPublicRoutes } from './public.ts';
import { registerSettingsRoutes } from './settings.ts';
import { registerStaffRoutes } from './staff.ts';

export interface SchedulingRoutesOptions {
  readonly spaces: SchedulingSpaces;
  readonly ports: SchedulingPorts;
  readonly getRedis: () => Promise<Redis | null>;
  readonly cache?: FreeTimeCache | undefined;
  readonly gatewayToken: () => string | undefined;
  readonly serviceToken: () => string | undefined;
  readonly releaseOn: (ctx: { readonly tenantId?: string | undefined }) => boolean;
  readonly now?: (() => Date) | undefined;
  readonly failAfterStepIndex?: number | undefined;
}

export async function schedulingRoutes(app: FastifyInstance, opts: SchedulingRoutesOptions): Promise<void> {
  problemHandler(app);

  const assertFlag = (req: FastifyRequest, tenantId?: string) => {
    if (req.url.startsWith('/v1/internal/')) return;
    if (!opts.releaseOn({ tenantId })) throw new AppError('platform.not_found', 404);
  };

  registerPublicRoutes(app, {
    spaces: opts.spaces,
    ports: opts.ports,
    cache: opts.cache,
    gatewayToken: opts.gatewayToken,
    assertFlag,
    now: opts.now,
  });

  registerStaffRoutes(app, {
    spaces: opts.spaces,
    ports: opts.ports,
    cache: opts.cache,
    gatewayToken: opts.gatewayToken,
    assertFlag,
    now: opts.now,
  });

  registerPolicyRoutes(app, {
    spaces: opts.spaces,
    tenancy: opts.ports.tenancy,
    gatewayToken: opts.gatewayToken,
    assertFlag,
    now: opts.now,
  });

  registerSettingsRoutes(app, {
    spaces: opts.spaces,
    gatewayToken: opts.gatewayToken,
    serviceToken: opts.serviceToken,
    assertFlag,
    onSettingsUpdated: opts.cache ? (tenantId) => opts.cache!.invalidateTenant(tenantId).then(() => undefined) : undefined,
    now: opts.now,
  });

  registerInternalRoutes(app, {
    spaces: opts.spaces,
    ports: opts.ports,
    getRedis: opts.getRedis,
    cache: opts.cache,
    gatewayToken: opts.gatewayToken,
    serviceToken: opts.serviceToken,
    now: opts.now,
    failAfterStepIndex: opts.failAfterStepIndex,
  });
}
