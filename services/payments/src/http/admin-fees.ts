import { randomUUID } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import { money } from '@koovela/platform-money';
import { trustedActor, trustedRoles, type ActorContext } from '@koovela/platform-tenancy';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import {
  isFeeConfigApproved,
  MissingFeeConfigError,
  selectActiveFeeConfig,
  type FeeConfigStatus,
  type FeeConfigVersion,
} from '../fees/config.ts';
import {
  approveFeeConfigVersion,
  isMysqlMissingTableError,
  listFeeConfigVersions,
  proposeFeeConfigVersion,
} from '../fees/repository.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const proposeBodySchema = z.strictObject({
  take_rate_bps: z.number().int().min(0).max(10_000),
  booking_fee_cents: z.number().int().min(0),
  idle_fee_bps: z.number().int().min(0).max(10_000),
  valid_from: z.string().datetime(),
  justification: z.string().trim().min(1).max(500).optional(),
});

const approveParamsSchema = z.object({
  version_id: z.string().min(1).max(36),
});

const approveBodySchema = z
  .strictObject({
    justification: z.string().trim().min(1).max(500).optional(),
  })
  .optional();

export interface SerializedFeeConfigVersion {
  readonly id: string;
  readonly take_rate_bps: ReturnType<typeof Number>;
  readonly booking_fee_cents: ReturnType<typeof Number>;
  readonly idle_fee_bps: ReturnType<typeof Number>;
  readonly valid_from: string;
  readonly approved_by_first: string;
  readonly approved_by_second: string | null;
  readonly status: FeeConfigStatus;
  readonly created_at: string;
}

export interface AdminFeeRouteOptions {
  readonly gatewayToken: () => string | undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly platformDb?: Kysely<any> | undefined;
  readonly versions?: FeeConfigVersion[] | undefined;
  readonly now?: (() => Date) | undefined;
}

function normalizeUuid(raw: unknown, fallback?: string): string {
  if (typeof raw === 'string' && UUID_RE.test(raw.trim())) {
    return raw.trim();
  }
  return fallback ?? randomUUID();
}

function serializeFeeConfigVersion(v: FeeConfigVersion): SerializedFeeConfigVersion {
  const approved = isFeeConfigApproved(v);
  const bookingCents =
    typeof v.bookingFeeCents === 'bigint' ? v.bookingFeeCents : v.bookingFeeCents.cents;
  return {
    id: v.id,
    take_rate_bps: v.takeRateBps,
    booking_fee_cents: Number(bookingCents),
    idle_fee_bps: v.idleFeeBps,
    valid_from: v.validFrom.toISOString(),
    approved_by_first: v.approvedByFirst,
    approved_by_second: v.approvedBySecond.trim().length > 0 ? v.approvedBySecond : null,
    status: approved ? 'approved' : 'pending_approval',
    created_at: (v.createdAt ?? v.validFrom).toISOString(),
  };
}

function requireAdminFeeActor(
  req: FastifyRequest,
  gatewayToken: string | undefined,
  opts: { readonly blockSupportSession: boolean },
): {
  readonly actor: ActorContext;
  readonly profile: 'finance_ops' | 'sre';
  readonly requestId: string;
  readonly correlationId: string;
} {
  const actor = trustedActor(req.headers, gatewayToken);
  const roles = trustedRoles(req.headers, gatewayToken);
  const hasRole = roles.some((r) => r === 'finance_ops' || r === 'sre');
  if (!actor || !hasRole) {
    throw new AppError('platform.forbidden', 403);
  }
  if (opts.blockSupportSession) {
    const isSupportSession =
      actor.kind === 'support' || Boolean(actor.support_session_id) || roles.includes('support');
    if (isSupportSession) {
      throw new AppError('authz.forbidden', 403);
    }
  }
  const requestId = normalizeUuid(req.headers['x-request-id'] ?? req.id);
  const correlationId = normalizeUuid(req.headers['x-correlation-id'], requestId);
  return {
    actor,
    profile: roles.includes('finance_ops') ? 'finance_ops' : 'sre',
    requestId,
    correlationId,
  };
}

function pickActive(versions: readonly FeeConfigVersion[], now: Date): FeeConfigVersion | null {
  try {
    return selectActiveFeeConfig(versions, now);
  } catch (err) {
    if (err instanceof MissingFeeConfigError) {
      return null;
    }
    throw err;
  }
}

export function registerAdminFeeRoutes(app: FastifyInstance, opts: AdminFeeRouteOptions): void {
  const memoryVersions = opts.versions ?? [];

  app.get('/v1/admin/payments/fee-config', async (req) => {
    requireAdminFeeActor(req, opts.gatewayToken(), { blockSupportSession: false });
    const now = opts.now ? opts.now() : new Date();

    let all: readonly FeeConfigVersion[];
    if (opts.platformDb) {
      try {
        all = await listFeeConfigVersions(opts.platformDb);
      } catch (err) {
        if (isMysqlMissingTableError(err)) {
          all = [];
        } else {
          throw err;
        }
      }
    } else {
      all = [...memoryVersions].sort((a, b) => b.validFrom.getTime() - a.validFrom.getTime());
    }

    const active = pickActive(all, now);
    return {
      active: active ? serializeFeeConfigVersion(active) : null,
      versions: all.map(serializeFeeConfigVersion),
    };
  });

  app.put('/v1/admin/payments/fee-config', async (req, reply) => {
    const { actor, profile, requestId, correlationId } = requireAdminFeeActor(
      req,
      opts.gatewayToken(),
      { blockSupportSession: true },
    );

    const parsed = proposeBodySchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError('platform.validation_failed', 422);
    }

    const body = parsed.data;
    const now = opts.now ? opts.now() : new Date();
    const validFrom = new Date(body.valid_from);

    if (opts.platformDb) {
      const created = await proposeFeeConfigVersion(opts.platformDb, {
        takeRateBps: body.take_rate_bps,
        bookingFeeCents: BigInt(body.booking_fee_cents),
        idleFeeBps: body.idle_fee_bps,
        validFrom,
        actorId: actor.subject_id,
        now,
        audit: {
          profile,
          ip: req.ip,
          requestId,
          correlationId,
          justification: body.justification,
        },
      });
      return reply.status(200).send(serializeFeeConfigVersion(created));
    }

    const cfg: FeeConfigVersion = {
      id: `fcv_${randomUUID().replace(/-/g, '').slice(0, 22)}`,
      takeRateBps: body.take_rate_bps,
      bookingFeeCents: money(BigInt(body.booking_fee_cents)),
      idleFeeBps: body.idle_fee_bps,
      validFrom,
      approvedByFirst: actor.subject_id,
      approvedBySecond: '',
      status: 'pending_approval',
      createdAt: now,
    };
    memoryVersions.push(cfg);
    return reply.status(200).send(serializeFeeConfigVersion(cfg));
  });

  app.post('/v1/admin/payments/fee-config/:version_id/approve', async (req, reply) => {
    const { actor, profile, requestId, correlationId } = requireAdminFeeActor(
      req,
      opts.gatewayToken(),
      { blockSupportSession: true },
    );

    const paramsParsed = approveParamsSchema.safeParse(req.params);
    if (!paramsParsed.success) {
      throw new AppError('platform.validation_failed', 422);
    }

    const bodyParsed = approveBodySchema.safeParse(req.body ?? undefined);
    if (!bodyParsed.success) {
      throw new AppError('platform.validation_failed', 422);
    }

    const now = opts.now ? opts.now() : new Date();

    if (opts.platformDb) {
      const approved = await approveFeeConfigVersion(opts.platformDb, {
        versionId: paramsParsed.data.version_id,
        approverId: actor.subject_id,
        now,
        audit: {
          profile,
          ip: req.ip,
          requestId,
          correlationId,
          justification: bodyParsed.data?.justification,
        },
      });
      return reply.status(200).send(serializeFeeConfigVersion(approved));
    }

    const idx = memoryVersions.findIndex((v) => v.id === paramsParsed.data.version_id);
    if (idx === -1) {
      throw new AppError('payments.not_found', 404);
    }
    const existing = memoryVersions[idx]!;
    if (existing.approvedBySecond.trim().length > 0) {
      throw new AppError('payments.fee_config_already_approved', 409);
    }
    if (existing.approvedByFirst === actor.subject_id) {
      throw new AppError('payments.dual_approval_same_actor', 409);
    }
    const updated: FeeConfigVersion = {
      ...existing,
      approvedBySecond: actor.subject_id,
      status: 'approved',
    };
    memoryVersions[idx] = updated;
    return reply.status(200).send(serializeFeeConfigVersion(updated));
  });
}
