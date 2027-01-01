import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { trustedActor, uuidToBin } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import { cancelAppointment } from '../appointments/cancel.ts';
import { confirmMyAppointment } from '../appointments/confirm.ts';
import { createDraftAppointment } from '../appointments/create.ts';
import { rescheduleAppointment } from '../appointments/reschedule.ts';
import type { AppointmentRow } from '../appointments/transition.ts';
import { buildAppointmentView, generateAppointmentIcs, resolveDisplayMeta } from '../appointments/view.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { NoteCrypto } from '../crypto.ts';
import { listMyAppointments, resolveConsumerAppointmentTenant } from '../projections/consumer-index.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { publicTenant } from './caller.ts';
import { createIdempotencyStore } from './idempotency.ts';
import { parseWith } from './problem.ts';

const uuid = z.uuid();
const idemHeader = z.string().min(1).max(128);

const draftBody = z.strictObject({
  branch_id: uuid,
  item_kind: z.enum(['service', 'combo']),
  item_id: uuid,
  professional_id: uuid.nullable().optional(),
  subject_id: uuid.nullable().optional(),
  start: z.iso.datetime({ offset: true }),
  src: z.enum(['link', 'qr', 'direct']).default('direct'),
  channel: z.enum(['consumer_app', 'consumer_web']).default('consumer_web'),
  campaign_token: z.string().nullable().optional(),
  origin_ref: z.string().max(120).nullable().optional(),
  balance_account_id: z.uuid().nullable().optional(),
});

const listQuery = z.strictObject({
  scope: z.enum(['upcoming', 'past']).default('upcoming'),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const confirmBody = z.strictObject({
  note: z.string().max(300).nullable().optional(),
  policy_version_ack: uuid.nullable().optional(),
});

const rescheduleBody = z.strictObject({
  start: z.iso.datetime({ offset: true }),
  professional_id: uuid.nullable().optional(),
});

const cancelBody = z.strictObject({
  reason: z.string().max(200).nullable().optional(),
  consequence_ack: z.boolean().optional(),
});

export interface ConsumerAppointmentRoutesOptions {
  readonly spaces: SchedulingSpaces;
  readonly ports: SchedulingPorts;
  readonly getRedis: () => Promise<Redis | null>;
  readonly getNoteCrypto: () => NoteCrypto;
  readonly cache?: FreeTimeCache | undefined;
  readonly gatewayToken: () => string | undefined;
  readonly releaseAppointmentsOn: (ctx: { readonly tenantId?: string | undefined }) => boolean;
  readonly now?: (() => Date) | undefined;
}

export function consumerAppointmentRoutes(app: FastifyInstance, opts: ConsumerAppointmentRoutesOptions): void {
  const idemStore = createIdempotencyStore(opts.getRedis);

  const requireConsumer = (req: FastifyRequest): string => {
    const actor = trustedActor(req.headers, opts.gatewayToken());
    if (!actor || actor.kind !== 'consumer') {
      throw new AppError('platform.unauthorized', 401);
    }
    return actor.subject_id;
  };

  const assertFlag = (tenantId?: string): void => {
    if (!opts.releaseAppointmentsOn(tenantId ? { tenantId } : {})) {
      throw new AppError('platform.not_found', 404);
    }
  };

  const handleCreateDraft = async (
    req: FastifyRequest<{ Params: { slug: string } }>,
    reply: import('fastify').FastifyReply,
  ) => {
    const tenantId = publicTenant(req, opts.gatewayToken());
    assertFlag(tenantId);
    const consumerId = requireConsumer(req);
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(draftBody, req.body, '/body');

    const out = await idemStore.withIdempotency(tenantId, `draft_${consumerId}`, idem, 201, () =>
      createDraftAppointment(
        {
          tenant: opts.spaces.tenant(tenantId),
          projections: opts.spaces.projections,
          ports: opts.ports,
          getRedis: opts.getRedis,
          cache: opts.cache,
          now: opts.now,
        },
        {
          tenantId,
          slug: req.params.slug,
          consumerId,
          branchId: body.branch_id,
          itemKind: body.item_kind,
          itemId: body.item_id,
          professionalId: body.professional_id,
          subjectId: body.subject_id,
          startIso: body.start,
          src: body.src,
          channel: body.channel,
          campaignToken: body.campaign_token,
          originRef: body.origin_ref,
          balanceAccountId: body.balance_account_id,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  };

  app.post<{ Params: { slug: string } }>('/v1/consumer/businesses/:slug/appointments', handleCreateDraft);
  app.post<{ Params: { slug: string } }>('/v1/public/:slug/appointments', handleCreateDraft);

  app.get('/v1/consumer/appointments', async (req) => {
    assertFlag();
    const consumerId = requireConsumer(req);
    const q = parseWith(listQuery, req.query, '/query');
    return listMyAppointments(opts.spaces.projections, consumerId, {
      scope: q.scope,
      cursor: q.cursor,
      limit: q.limit,
      now: opts.now?.(),
    });
  });

  app.get<{ Params: { appointment_id: string } }>('/v1/consumer/appointments/:appointment_id', async (req) => {
    const consumerId = requireConsumer(req);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const resolved = await resolveConsumerAppointmentTenant(opts.spaces.projections, consumerId, appointmentId);
    if (!resolved) throw new AppError('scheduling.appointment_not_found', 404);
    assertFlag(resolved.tenant_id);

    const tenant = opts.spaces.tenant(resolved.tenant_id);
    const row = (await tenant
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', uuidToBin(appointmentId))
      .executeTakeFirst()) as AppointmentRow | undefined;

    if (!row) throw new AppError('scheduling.appointment_not_found', 404);
    const meta = await resolveDisplayMeta(
      { ports: opts.ports, projections: opts.spaces.projections },
      { tenantId: resolved.tenant_id, row },
    );
    return buildAppointmentView(tenant, row, meta, opts.now?.() ?? new Date());
  });

  app.post<{ Params: { appointment_id: string } }>('/v1/consumer/appointments/:appointment_id/confirm', async (req, reply) => {
    const consumerId = requireConsumer(req);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(confirmBody, req.body ?? {}, '/body');

    const resolved = await resolveConsumerAppointmentTenant(opts.spaces.projections, consumerId, appointmentId);
    if (!resolved) throw new AppError('scheduling.appointment_not_found', 404);
    assertFlag(resolved.tenant_id);

    const out = await idemStore.withIdempotency(consumerId, `confirm_${appointmentId}`, idem, 200, () =>
      confirmMyAppointment(
        {
          tenantFor: (tid) => opts.spaces.tenant(tid),
          projections: opts.spaces.projections,
          ports: opts.ports,
          noteCrypto: opts.getNoteCrypto(),
          cache: opts.cache,
          now: opts.now,
        },
        {
          appointmentId,
          consumerId,
          note: body.note,
          policyVersionAck: body.policy_version_ack,
          ip: req.ip || null,
          device: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 255) : null,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.post<{ Params: { appointment_id: string } }>('/v1/consumer/appointments/:appointment_id/reschedule', async (req, reply) => {
    const consumerId = requireConsumer(req);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(rescheduleBody, req.body, '/body');

    const resolved = await resolveConsumerAppointmentTenant(opts.spaces.projections, consumerId, appointmentId);
    if (!resolved) throw new AppError('scheduling.appointment_not_found', 404);
    assertFlag(resolved.tenant_id);

    const out = await idemStore.withIdempotency(consumerId, `reschedule_${appointmentId}`, idem, 200, () =>
      rescheduleAppointment(
        {
          tenantFor: (tid) => opts.spaces.tenant(tid),
          projections: opts.spaces.projections,
          ports: opts.ports,
          getRedis: opts.getRedis,
          cache: opts.cache,
          now: opts.now,
        },
        {
          appointmentId,
          actorType: 'consumer',
          actorId: consumerId,
          startIso: body.start,
          professionalId: body.professional_id,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.post<{ Params: { appointment_id: string } }>('/v1/consumer/appointments/:appointment_id/cancel', async (req, reply) => {
    const consumerId = requireConsumer(req);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(cancelBody, req.body ?? {}, '/body');

    const resolved = await resolveConsumerAppointmentTenant(opts.spaces.projections, consumerId, appointmentId);
    if (!resolved) throw new AppError('scheduling.appointment_not_found', 404);
    assertFlag(resolved.tenant_id);

    const out = await idemStore.withIdempotency(consumerId, `cancel_${appointmentId}`, idem, 200, () =>
      cancelAppointment(
        {
          tenantFor: (tid) => opts.spaces.tenant(tid),
          projections: opts.spaces.projections,
          ports: opts.ports,
          cache: opts.cache,
          now: opts.now,
        },
        {
          appointmentId,
          actorType: 'consumer',
          actorId: consumerId,
          reason: body.reason,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.get<{ Params: { appointment_id: string } }>('/v1/consumer/appointments/:appointment_id/ics', async (req, reply) => {
    const consumerId = requireConsumer(req);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const resolved = await resolveConsumerAppointmentTenant(opts.spaces.projections, consumerId, appointmentId);
    if (!resolved) throw new AppError('scheduling.appointment_not_found', 404);
    assertFlag(resolved.tenant_id);

    const tenant = opts.spaces.tenant(resolved.tenant_id);
    const row = (await tenant
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', uuidToBin(appointmentId))
      .executeTakeFirst()) as AppointmentRow | undefined;

    if (!row) throw new AppError('scheduling.appointment_not_found', 404);
    const meta = await resolveDisplayMeta(
      { ports: opts.ports, projections: opts.spaces.projections },
      { tenantId: resolved.tenant_id, row },
    );
    const view = await buildAppointmentView(tenant, row, meta);
    const ics = generateAppointmentIcs(view);

    return reply
      .header('content-type', 'text/calendar; charset=utf-8')
      .header('content-disposition', `attachment; filename="agendamento-${appointmentId}.ics"`)
      .send(ics);
  });
}
