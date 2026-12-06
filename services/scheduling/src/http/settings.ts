import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { TENANT_HEADER, trustedTenant } from '@koovela/platform-tenancy';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { getSchedulingSettings, updateSchedulingSettings } from '../availability/settings.ts';
import { assertRoles, tenantCaller } from './caller.ts';
import { parseWith, requireBearer } from './problem.ts';

const uuid = z.uuid();

const updateSettingsBody = z.strictObject({
  business_id: uuid,
  slot_grid_min: z.union([z.literal(5), z.literal(10), z.literal(15), z.literal(20), z.literal(30), z.literal(60)]).optional(),
  min_lead_min: z.number().int().min(0).max(4320).optional(),
  horizon_days: z.number().int().min(7).max(365).optional(),
  consumer_picks_professional: z.boolean().optional(),
  any_professional_rule: z.literal('least_busy_day').optional(),
});

export interface SettingsRoutesOptions {
  readonly spaces: SchedulingSpaces;
  readonly gatewayToken: () => string | undefined;
  readonly serviceToken: () => string | undefined;
  readonly assertFlag: (req: FastifyRequest, tenantId?: string) => void;
  readonly onSettingsUpdated?: ((tenantId: string, businessId: string) => Promise<void>) | undefined;
  readonly now?: (() => Date) | undefined;
}

export function registerSettingsRoutes(app: FastifyInstance, opts: SettingsRoutesOptions): void {
  app.get('/v1/tenant/scheduling/settings', async (req) => {
    const c = tenantCaller(req, opts.gatewayToken());
    opts.assertFlag(req, c.tenantId);
    assertRoles(c, ['owner', 'manager', 'support']);
    const q = parseWith(z.object({ business_id: uuid }), req.query, '/query');
    return getSchedulingSettings(opts.spaces.tenant(c.tenantId), q.business_id);
  });

  app.put('/v1/tenant/scheduling/settings', async (req) => {
    const c = tenantCaller(req, opts.gatewayToken());
    opts.assertFlag(req, c.tenantId);
    assertRoles(c, ['owner']);
    const body = parseWith(updateSettingsBody, req.body, '/body');
    const updated = await updateSchedulingSettings({ tenant: opts.spaces.tenant(c.tenantId), now: opts.now }, c, body);
    await opts.onSettingsUpdated?.(c.tenantId, body.business_id).catch(() => undefined);
    return updated;
  });

  app.get('/v1/internal/scheduling/settings', async (req) => {
    requireBearer(req, opts.serviceToken());
    const tenantId = parseWith(uuid, req.headers[TENANT_HEADER] ?? trustedTenant(req.headers, opts.gatewayToken()), `/headers/${TENANT_HEADER}`);
    if (!tenantId) throw new AppError('platform.unauthorized', 401);
    const q = parseWith(z.object({ business_id: uuid }), req.query, '/query');
    return getSchedulingSettings(opts.spaces.tenant(tenantId), q.business_id);
  });
}
