import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { redisKey, runWithTenant, TENANT_HEADER, trustedTenant } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import { idleFeeContext } from '../idle/fee.ts';
import { cancelAppointment } from '../appointments/cancel.ts';
import { rescheduleAppointment } from '../appointments/reschedule.ts';
import { commissionInputFor } from '../appointments/commission-items.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { Caller } from '../context.ts';
import { confirmOccupancy, extendHold, listOccupancies } from '../occupancy/hold.ts';
import { releaseOccupancy } from '../occupancy/release.ts';
import { createOccupancy } from '../occupancy/write.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { parseWith, requireBearer } from './problem.ts';

const uuid = z.uuid();
const ORIGIN_VALUES = [
  'consumer_app',
  'consumer_web',
  'staff_panel',
  'pro_app',
  'series',
  'waitlist',
  'idle_offer',
  'class',
  'combo_swap',
  'lesson',
  'event_hold',
  'discovery',
  'campaign',
  'favorite',
] as const;

const holdBody = z.strictObject({
  branch_id: uuid,
  item_kind: z.enum(['service', 'combo']),
  item_id: uuid,
  service_version_id: uuid.optional(),
  professional_id: uuid.nullable().optional(),
  resource_id: uuid.nullable().optional(),
  start: z.iso.datetime(),
  origin: z.enum(ORIGIN_VALUES),
  consumer_id: uuid.nullable().optional(),
  subject_id: uuid.nullable().optional(),
});

const definitiveBody = holdBody.extend({
  appointment_id: uuid,
  override: z.strictObject({ reason: z.string().min(5).max(500) }).optional(),
});

const confirmBody = z.strictObject({ appointment_id: uuid });
const releaseBody = z.strictObject({ reason: z.enum(['cancelled', 'rescheduled', 'hold_abandoned', 'no_show_released']) });
const idemHeader = z.string().min(1).max(128);

export interface InternalRoutesOptions {
  readonly spaces: SchedulingSpaces;
  readonly ports: SchedulingPorts;
  readonly getRedis: () => Promise<Redis | null>;
  readonly cache?: FreeTimeCache | undefined;
  readonly gatewayToken: () => string | undefined;
  readonly serviceToken: () => string | undefined;
  readonly now?: (() => Date) | undefined;
  readonly failAfterStepIndex?: number | undefined;
}

export function registerInternalRoutes(app: FastifyInstance, opts: InternalRoutesOptions): void {
  const localIdem = new Map<string, { status: number; body: unknown }>();

  const requireServiceTenant = (req: FastifyRequest): string => {
    requireBearer(req, opts.serviceToken());
    const tid = parseWith(uuid, req.headers[TENANT_HEADER] ?? trustedTenant(req.headers, opts.gatewayToken()), `/headers/${TENANT_HEADER}`);
    if (!tid) throw new AppError('platform.unauthorized', 401);
    return tid;
  };

  async function withIdempotency<T>(
    tenantId: string,
    op: string,
    idemKey: string,
    status: number,
    fn: () => Promise<T>,
  ): Promise<{ status: number; body: T }> {
    const cacheKey = `${tenantId}:${op}:${idemKey}`;
    const memHit = localIdem.get(cacheKey);
    if (memHit) return { status: memHit.status, body: memHit.body as T };

    const redis = await opts.getRedis().catch(() => null);
    const encodedOp = encodeURIComponent(op);
    const encodedIdem = encodeURIComponent(idemKey);
    if (redis) {
      const cached = await runWithTenant(tenantId, () => redis.get(redisKey('idem', 'sched', encodedOp, encodedIdem))).catch(() => null);
      if (cached) {
        return JSON.parse(cached) as { status: number; body: T };
      }
    }

    const body = await fn();
    const res = { status, body };
    localIdem.set(cacheKey, res);
    if (localIdem.size > 5000) localIdem.clear();
    if (redis) {
      await runWithTenant(tenantId, () => redis.set(redisKey('idem', 'sched', encodedOp, encodedIdem), JSON.stringify(res), 'EX', 86_400)).catch(() => undefined);
    }
    return res;
  }

  const callerFromHeaders = (req: FastifyRequest, tenantId: string): Caller | undefined => {
    const actorHeader = req.headers['x-koovela-operator'];
    const actorId = typeof actorHeader === 'string' && uuid.safeParse(actorHeader).success ? actorHeader : undefined;
    if (!actorId) return undefined;
    return {
      accountId: actorId,
      tenantId,
      roles: ['receptionist'],
      branchScope: null,
      ip: String(req.headers['x-koovela-client-ip'] ?? req.ip),
      requestId: req.id,
      correlationId: currentContext()?.correlation_id ?? req.id,
    };
  };

  app.post('/v1/internal/scheduling/occupancies/holds', async (req, reply) => {
    const tenantId = requireServiceTenant(req);
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(holdBody, req.body, '/body');
    const out = await withIdempotency(tenantId, 'createHold', idem, 201, () =>
      createOccupancy(
        {
          tenant: opts.spaces.tenant(tenantId),
          projections: opts.spaces.projections,
          ports: opts.ports,
          getRedis: opts.getRedis,
          cache: opts.cache,
          now: opts.now,
          failAfterStepIndex: opts.failAfterStepIndex,
        },
        {
          ...body,
          tenantId,
          kind: 'hold',
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.post<{ Params: { occupancy_id: string } }>('/v1/internal/scheduling/occupancies/:occupancy_id/extend', async (req) => {
    const tenantId = requireServiceTenant(req);
    return extendHold(
      { tenant: opts.spaces.tenant(tenantId), now: opts.now },
      { tenantId, occupancyId: req.params.occupancy_id, correlationId: currentContext()?.correlation_id ?? req.id },
    );
  });

  app.post<{ Params: { occupancy_id: string } }>('/v1/internal/scheduling/occupancies/:occupancy_id/confirm', async (req, reply) => {
    const tenantId = requireServiceTenant(req);
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(confirmBody, req.body, '/body');
    const out = await withIdempotency(tenantId, `confirm_${req.params.occupancy_id}`, idem, 200, () =>
      confirmOccupancy(
        {
          tenant: opts.spaces.tenant(tenantId),
          projections: opts.spaces.projections,
          ports: opts.ports,
          cache: opts.cache,
          now: opts.now,
        },
        {
          tenantId,
          occupancyId: req.params.occupancy_id,
          appointmentId: body.appointment_id,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.post('/v1/internal/scheduling/occupancies', async (req, reply) => {
    const tenantId = requireServiceTenant(req);
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(definitiveBody, req.body, '/body');
    const caller = callerFromHeaders(req, tenantId) ?? {
      accountId: '00000000-0000-7000-8000-000000000000',
      tenantId,
      roles: ['owner'],
      branchScope: null,
      ip: req.ip,
      requestId: req.id,
      correlationId: currentContext()?.correlation_id ?? req.id,
    };
    const out = await withIdempotency(tenantId, 'createDefinitive', idem, 201, () =>
      createOccupancy(
        {
          tenant: opts.spaces.tenant(tenantId),
          projections: opts.spaces.projections,
          ports: opts.ports,
          getRedis: opts.getRedis,
          cache: opts.cache,
          now: opts.now,
          failAfterStepIndex: opts.failAfterStepIndex,
        },
        {
          ...body,
          tenantId,
          kind: 'definitive',
          caller,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.get('/v1/internal/scheduling/occupancies', async (req) => {
    const tenantId = requireServiceTenant(req);
    const q = parseWith(z.object({ professional_id: uuid, from: z.iso.datetime(), to: z.iso.datetime() }), req.query, '/query');
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (to.getTime() <= from.getTime()) throw new AppError('platform.validation_failed', 422);
    const items = await listOccupancies(opts.spaces.tenant(tenantId), { professionalId: q.professional_id, from, to });
    return { items };
  });

  app.post<{ Params: { occupancy_id: string } }>('/v1/internal/scheduling/occupancies/:occupancy_id/release', async (req, reply) => {
    const tenantId = requireServiceTenant(req);
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(releaseBody, req.body, '/body');
    const out = await withIdempotency(tenantId, `release_${req.params.occupancy_id}`, idem, 200, () =>
      releaseOccupancy(
        { tenant: opts.spaces.tenant(tenantId), projections: opts.spaces.projections, cache: opts.cache, now: opts.now },
        {
          tenantId,
          occupancyId: req.params.occupancy_id,
          reason: body.reason,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  // Estados dos agendamentos para as métricas mensais da 012 (REQ-PAG-073: atendimentos concluídos e pagos).
  app.post('/v1/internal/scheduling/appointments/states', async (req) => {
    const tenantId = requireServiceTenant(req);
    const body = parseWith(
      z.strictObject({ appointment_ids: z.array(uuid).min(1).max(500) }),
      req.body,
      '',
    );
    const { binToUuid, uuidToBin } = await import('@koovela/platform-tenancy');
    const rows = await opts.spaces
      .tenant(tenantId)
      .selectFrom('scheduling_appointment')
      .select(['appointment_id', 'state'])
      .where(
        'appointment_id',
        'in',
        [...new Set(body.appointment_ids)].map((id) => uuidToBin(id)),
      )
      .execute();
    return {
      items: rows.map((r) => ({ appointment_id: binToUuid(r.appointment_id), state: r.state })),
    };
  });

  app.get('/v1/internal/scheduling/appointments/in-window', async (req) => {
    const tenantId = requireServiceTenant(req);
    const q = parseWith(
      z.object({
        branch_id: uuid.optional(),
        professional_id: uuid.optional(),
        from: z.iso.datetime({ offset: true }),
        to: z.iso.datetime({ offset: true }),
      }),
      req.query,
      '/query',
    );
    const from = new Date(q.from);
    const to = new Date(q.to);
    if (to.getTime() <= from.getTime()) throw new AppError('platform.validation_failed', 422);

    const { binToUuid, uuidToBin } = await import('@koovela/platform-tenancy');
    let query = opts.spaces
      .tenant(tenantId)
      .selectFrom('scheduling_appointment')
      .select(['appointment_id', 'branch_id', 'professional_id', 'start_at', 'end_at', 'state'])
      .where('state', 'in', ['CONFIRMADO', 'EM_ATENDIMENTO'])
      .where('start_at', '<', to)
      .where('end_at', '>', from);

    if (q.branch_id) query = query.where('branch_id', '=', uuidToBin(q.branch_id));
    if (q.professional_id) query = query.where('professional_id', '=', uuidToBin(q.professional_id));

    const rows = await query.orderBy('start_at', 'asc').execute();
    return {
      count: rows.length,
      items: rows.map((r) => ({
        appointment_id: binToUuid(r.appointment_id),
        branch_id: binToUuid(r.branch_id),
        professional_id: binToUuid(r.professional_id),
        start_at: new Date(r.start_at).toISOString(),
        end_at: new Date(r.end_at).toISOString(),
        state: r.state,
      })),
    };
  });

  app.get<{ Params: { appointment_id: string } }>(
    '/v1/internal/scheduling/appointments/:appointment_id/payment-context',
    async (req) => {
      const tenantId = requireServiceTenant(req);
      const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
      const { binToUuid, uuidToBin } = await import('@koovela/platform-tenancy');
      const { parseFrozen } = await import('../appointments/transition.ts');

      const tenant = opts.spaces.tenant(tenantId);
      const row = await tenant
        .selectFrom('scheduling_appointment')
        .select([
          'appointment_id',
          'business_id',
          'branch_id',
          'consumer_id',
          'professional_id',
          'item_kind',
          'item_id',
          'state',
          'origin',
          'occupancy_id',
          'price_snapshot_cents',
          'campaign_discount_cents',
          'loyalty_discount_cents',
          'idle_discount_cents',
          'final_amount_cents',
          'currency',
          'frozen',
          'rescheduled_from_id',
          'created_at',
        ])
        .where('appointment_id', '=', uuidToBin(appointmentId))
        .executeTakeFirst();

      if (!row) {
        throw new AppError('scheduling.appointment_not_found', 404);
      }

      let serviceId: string | null = null;
      if (row.item_kind === 'service') {
        serviceId = binToUuid(row.item_id);
      } else {
        const firstStep = await tenant
          .selectFrom('scheduling_appointment_step')
          .select(['service_id'])
          .where('appointment_id', '=', row.appointment_id)
          .orderBy('step_index', 'asc')
          .limit(1)
          .executeTakeFirst();
        serviceId = firstStep ? binToUuid(firstStep.service_id) : null;
      }

      let holdExpiresAt: string | null = null;
      if (row.occupancy_id) {
        const occ = await tenant
          .selectFrom('scheduling_occupancy')
          .select(['expires_at'])
          .where('occupancy_id', '=', row.occupancy_id)
          .executeTakeFirst();
        if (occ?.expires_at) {
          holdExpiresAt = new Date(occ.expires_at).toISOString();
        }
      }

      const amountCents =
        row.final_amount_cents !== null ? Number(row.final_amount_cents) : Number(row.price_snapshot_cents);
      // Valor a cobrar no checkout da 012 (T028): o sinal congelado na confirmação; sem ele, o valor cheio.
      const frozen = parseFrozen(row.frozen);
      const depositDue = frozen.deposit_due_cents ? Number(frozen.deposit_due_cents) : null;
      const idleFee = await idleFeeContext(opts.ports, tenantId, row);
      const commission = await commissionInputFor({ tenant, ports: opts.ports, tenantId }, row);

      return {
        appointment_id: binToUuid(row.appointment_id),
        business_id: binToUuid(row.business_id),
        branch_id: binToUuid(row.branch_id),
        consumer_id: binToUuid(row.consumer_id),
        professional_id: binToUuid(row.professional_id),
        ...(serviceId ? { service_id: serviceId } : {}),
        state: row.state,
        amount_cents: amountCents,
        amount_due_cents: depositDue ?? amountCents,
        full_price_cents: Number(row.price_snapshot_cents),
        loyalty_discount_cents: Number(row.loyalty_discount_cents),
        campaign_discount_cents: Number(row.campaign_discount_cents),
        ...idleFee,
        charge_kind: depositDue !== null ? 'deposit' : 'full',
        currency: row.currency,
        hold_expires_at: holdExpiresAt,
        frozen,
        commission: commission && {
          ...commission,
          items: commission.items.map((item) => ({
            ...item,
            full_price_cents: Number(item.full_price_cents),
            discount_cents: Number(item.discount_cents),
          })),
        },
      };
    },
  );

  app.post<{ Params: { appointment_id: string } }>(
    '/v1/internal/scheduling/appointments/:appointment_id/cancel',
    async (req) => {
      const tenantId = requireServiceTenant(req);
      const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
      const body = parseWith(
        z.strictObject({ consumer_id: uuid, reason: z.string().max(500).nullable().optional() }),
        req.body,
        '/body',
      );
      const view = await cancelAppointment(
        {
          tenantFor: (t) => opts.spaces.tenant(t),
          projections: opts.spaces.projections,
          ports: opts.ports,
          cache: opts.cache,
          now: opts.now,
        },
        {
          appointmentId,
          actorType: 'consumer',
          actorId: body.consumer_id,
          tenantId,
          reason: body.reason ?? null,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      );
      return { appointment_id: view.appointment_id, state: view.state };
    },
  );

  app.post<{ Params: { appointment_id: string } }>(
    '/v1/internal/scheduling/appointments/:appointment_id/reschedule',
    async (req) => {
      const tenantId = requireServiceTenant(req);
      const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
      const body = parseWith(
        z.strictObject({
          consumer_id: uuid,
          starts_at: z.iso.datetime({ offset: true }),
          professional_id: uuid.nullable().optional(),
        }),
        req.body,
        '/body',
      );
      const view = await rescheduleAppointment(
        {
          tenantFor: (t) => opts.spaces.tenant(t),
          projections: opts.spaces.projections,
          ports: opts.ports,
          getRedis: opts.getRedis,
          cache: opts.cache,
          now: opts.now,
        },
        {
          appointmentId,
          actorType: 'consumer',
          actorId: body.consumer_id,
          tenantId,
          startIso: body.starts_at,
          professionalId: body.professional_id,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      );
      return { appointment_id: view.appointment_id, state: view.state, starts_at: view.start_at };
    },
  );
}
