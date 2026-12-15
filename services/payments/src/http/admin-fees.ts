import { randomUUID } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import { money } from '@koovela/platform-money';
import { trustedActor, trustedRoles } from '@koovela/platform-tenancy';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { selectActiveFeeConfig, validateFeeConfigVersion, type FeeConfigVersion } from '../fees/config.ts';

export function registerAdminFeeRoutes(
  app: FastifyInstance,
  opts: {
    readonly gatewayToken: () => string | undefined;
    readonly versions?: FeeConfigVersion[] | undefined;
  },
): void {
  const versions = opts.versions ?? [];

  app.get('/v1/admin/payments/fee-config', async (req) => {
    const actor = trustedActor(req.headers, opts.gatewayToken());
    const roles = trustedRoles(req.headers, opts.gatewayToken());
    if (!actor || !roles.some((r) => r === 'finance_ops' || r === 'sre')) {
      throw new AppError('platform.forbidden', 403);
    }
    const active = versions.length > 0 ? selectActiveFeeConfig(versions, new Date()) : null;
    return { active, versions };
  });

  app.put('/v1/admin/payments/fee-config', async (req, reply) => {
    const actor = trustedActor(req.headers, opts.gatewayToken());
    const roles = trustedRoles(req.headers, opts.gatewayToken());
    if (!actor || !roles.some((r) => r === 'finance_ops' || r === 'sre')) {
      throw new AppError('platform.forbidden', 403);
    }
    const body = z
      .object({
        take_rate_bps: z.number().int().min(0).max(5000),
        booking_fee_cents: z.number().int().min(0),
        idle_fee_bps: z.number().int().min(0).max(5000),
        valid_from: z.string().datetime(),
        approved_by_first: z.string().min(1),
        approved_by_second: z.string().min(1),
      })
      .parse(req.body);

    const cfg: FeeConfigVersion = {
      id: randomUUID().replace(/-/g, '').slice(0, 26),
      takeRateBps: body.take_rate_bps,
      bookingFeeCents: money(BigInt(body.booking_fee_cents)),
      idleFeeBps: body.idle_fee_bps,
      validFrom: new Date(body.valid_from),
      approvedByFirst: body.approved_by_first,
      approvedBySecond: body.approved_by_second,
    };
    validateFeeConfigVersion(cfg);
    versions.push(cfg);
    return reply.status(201).send(cfg);
  });
}
