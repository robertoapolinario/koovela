import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import { listAffectedAppointments, resolveAffectedAppointments } from '../agenda/affected.ts';
import { getTenantAgenda } from '../agenda/agenda.ts';
import { changeAppointmentProfessional } from '../agenda/commands.ts';
import { listPendingRecords } from '../agenda/pending-records.ts';
import { subscribeAgendaStream } from '../agenda/stream.ts';
import { checkInAppointment, checkOutAppointment } from '../appointments/attendance.ts';
import { cancelAppointment } from '../appointments/cancel.ts';
import { getAppointmentHistory } from '../appointments/history.ts';
import { correctAppointmentNoShow, markAppointmentNoShow } from '../appointments/no-show.ts';
import { rescheduleAppointment } from '../appointments/reschedule.ts';
import type { AppointmentRow } from '../appointments/transition.ts';
import { buildStaffAppointmentView, resolveDisplayMeta } from '../appointments/view.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { reachesBranch } from '../context.ts';
import type { NoteCrypto } from '../crypto.ts';
import { createManualAppointment } from '../manual/manual.ts';
import { searchTenantClients } from '../manual/search.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { assertRoles, tenantCaller } from './caller.ts';
import { createIdempotencyStore } from './idempotency.ts';
import { parseWith } from './problem.ts';

const uuid = z.uuid();
const idemHeader = z.string().min(1).max(128);

const agendaQuery = z.strictObject({
  branch_id: uuid,
  view: z.enum(['day', 'week']).default('day'),
  date: z.iso.date(),
  professional_id: uuid.optional(),
});

const streamQuery = z.strictObject({ branch_id: uuid });
const searchQuery = z.strictObject({ q: z.string().min(2).max(80) });
const branchOptQuery = z.strictObject({ branch_id: uuid.optional() });

const manualBody = z.strictObject({
  branch_id: uuid,
  item_kind: z.enum(['service', 'combo']),
  item_id: uuid,
  professional_id: uuid.nullable().optional(),
  subject_id: uuid.nullable().optional(),
  start: z.iso.datetime({ offset: true }),
  consumer_id: uuid.nullable().optional(),
  new_consumer: z.strictObject({ name: z.string().min(1).max(80), phone: z.string().min(8).max(24) }).nullable().optional(),
  note: z.string().max(300).nullable().optional(),
  override: z.strictObject({ reason: z.string().min(5).max(500) }).nullable().optional(),
  exceed_future_limit: z.boolean().default(false),
  policy_informed: z.boolean().default(false),
});

const checkInBody = z.strictObject({
  recorded_at: z.iso.datetime({ offset: true }).nullable().optional(),
  recorded_offline: z.boolean().default(false),
});

const checkOutBody = z.strictObject({
  final_amount: z.strictObject({ amount_cents: z.int().min(0), currency: z.literal('BRL') }).nullable().optional(),
  recorded_at: z.iso.datetime({ offset: true }).nullable().optional(),
  recorded_offline: z.boolean().default(false),
});

const reasonOptBody = z.strictObject({ reason: z.string().max(300).nullable().optional() });
const correctNoShowBody = z.strictObject({
  target_state: z.enum(['CONFIRMADO', 'CONCLUIDO']),
  reason: z.string().min(3).max(300),
});
const staffRescheduleBody = z.strictObject({
  start: z.iso.datetime({ offset: true }),
  professional_id: uuid.nullable().optional(),
  reason: z.string().max(300).nullable().optional(),
  override: z.strictObject({ reason: z.string().min(5).max(500) }).nullable().optional(),
});
const requiredReasonBody = z.strictObject({ reason: z.string().min(3).max(300) });
const changeProBody = z.strictObject({
  professional_id: uuid,
  reason: z.string().max(300).nullable().optional(),
});
const resolveAffectedBody = z.strictObject({
  items: z
    .array(
      z.strictObject({
        appointment_id: uuid,
        action: z.enum(['reschedule', 'change_professional', 'cancel', 'keep']),
        start: z.iso.datetime({ offset: true }).optional(),
        professional_id: uuid.optional(),
        reason: z.string().max(300).optional(),
      }),
    )
    .min(1)
    .max(50),
});

export interface StaffAppointmentRoutesOptions {
  readonly spaces: SchedulingSpaces;
  readonly ports: SchedulingPorts;
  readonly getRedis: () => Promise<Redis | null>;
  readonly getNoteCrypto: () => NoteCrypto;
  readonly cache?: FreeTimeCache | undefined;
  readonly gatewayToken: () => string | undefined;
  readonly releaseAppointmentsOn: (ctx: { readonly tenantId?: string | undefined }) => boolean;
  readonly now?: (() => Date) | undefined;
}

const VIEW_OTHERS_ROLES = ['owner', 'manager', 'receptionist', 'support'] as const;
const CREATE_ROLES = ['owner', 'manager', 'receptionist', 'support'] as const;
const ATTEND_ROLES = ['owner', 'manager', 'receptionist', 'professional'] as const;
const CANCEL_ROLES = ['owner', 'manager', 'receptionist', 'professional', 'support'] as const;
const REASSIGN_ROLES = ['owner', 'manager', 'receptionist', 'support'] as const;

export function staffAppointmentRoutes(app: FastifyInstance, opts: StaffAppointmentRoutesOptions): void {
  const idemStore = createIdempotencyStore(opts.getRedis);

  const assertFlag = (tenantId: string): void => {
    if (!opts.releaseAppointmentsOn({ tenantId })) {
      throw new AppError('platform.not_found', 404);
    }
  };

  app.get('/v1/tenant/agenda', async (req) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, VIEW_OTHERS_ROLES);
    const q = parseWith(agendaQuery, req.query, '/query');
    return getTenantAgenda(
      {
        tenant: opts.spaces.tenant(c.tenantId),
        projections: opts.spaces.projections,
        ports: opts.ports,
        noteCrypto: opts.getNoteCrypto(),
        now: opts.now,
      },
      {
        tenantId: c.tenantId,
        caller: c,
        branchId: q.branch_id,
        view: q.view,
        dateIso: q.date,
        professionalId: q.professional_id,
      },
    );
  });

  app.get('/v1/tenant/agenda/stream', async (req, reply) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, VIEW_OTHERS_ROLES);
    const q = parseWith(streamQuery, req.query, '/query');
    if (!reachesBranch(c, q.branch_id)) throw new AppError('authz.forbidden', 403);

    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });

    const lastEventId = typeof req.headers['last-event-id'] === 'string' ? req.headers['last-event-id'] : undefined;
    reply.raw.write(': connected\n\n');

    const unsub = subscribeAgendaStream(c.tenantId, q.branch_id, lastEventId, (evt) => {
      reply.raw.write(`id: ${evt.id}\nevent: agenda_changed\ndata: ${JSON.stringify(evt)}\n\n`);
    });
    const ping = setInterval(() => {
      reply.raw.write(': ping\n\n');
    }, 15_000);

    await new Promise<void>((resolve) => {
      req.raw.on('close', () => {
        clearInterval(ping);
        unsub();
        resolve();
      });
    });
    return reply;
  });

  app.get('/v1/tenant/clients/search', async (req) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, CREATE_ROLES);
    const q = parseWith(searchQuery, req.query, '/query');
    const items = await searchTenantClients(
      { tenant: opts.spaces.tenant(c.tenantId), ports: opts.ports },
      { query: q.q },
    );
    return { items };
  });

  app.post('/v1/tenant/appointments', async (req, reply) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, CREATE_ROLES);
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(manualBody, req.body, '/body');

    const out = await idemStore.withIdempotency(c.tenantId, 'manualCreate', idem, 201, () =>
      createManualAppointment(
        {
          tenant: opts.spaces.tenant(c.tenantId),
          projections: opts.spaces.projections,
          ports: opts.ports,
          noteCrypto: opts.getNoteCrypto(),
          getRedis: opts.getRedis,
          cache: opts.cache,
          now: opts.now,
        },
        {
          tenantId: c.tenantId,
          caller: c,
          branchId: body.branch_id,
          itemKind: body.item_kind,
          itemId: body.item_id,
          professionalId: body.professional_id,
          subjectId: body.subject_id,
          startIso: body.start,
          consumerId: body.consumer_id,
          newConsumer: body.new_consumer,
          note: body.note,
          override: body.override ?? undefined,
          exceedFutureLimit: body.exceed_future_limit,
          policyInformed: body.policy_informed,
          ip: req.ip || null,
          device: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 255) : null,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.get('/v1/tenant/appointments/affected', async (req) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, VIEW_OTHERS_ROLES);
    const q = parseWith(branchOptQuery, req.query, '/query');
    const items = await listAffectedAppointments(opts.spaces.tenant(c.tenantId), {
      caller: c,
      branchId: q.branch_id,
    });
    return { items };
  });

  app.post('/v1/tenant/appointments/affected/resolve', async (req, reply) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, REASSIGN_ROLES);
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(resolveAffectedBody, req.body, '/body');

    const out = await idemStore.withIdempotency(c.tenantId, 'resolveAffected', idem, 200, () =>
      resolveAffectedAppointments(
        {
          tenantFor: (tid) => opts.spaces.tenant(tid),
          projections: opts.spaces.projections,
          ports: opts.ports,
          getRedis: opts.getRedis,
          cache: opts.cache,
          now: opts.now,
        },
        {
          tenantId: c.tenantId,
          caller: c,
          items: body.items,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.get('/v1/tenant/appointments/pending-records', async (req) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, VIEW_OTHERS_ROLES);
    const q = parseWith(branchOptQuery, req.query, '/query');
    const items = await listPendingRecords(
      { tenant: opts.spaces.tenant(c.tenantId), projections: opts.spaces.projections, ports: opts.ports },
      { tenantId: c.tenantId, caller: c, branchId: q.branch_id },
    );
    return { items };
  });

  app.get<{ Params: { appointment_id: string } }>('/v1/tenant/appointments/:appointment_id', async (req) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, VIEW_OTHERS_ROLES);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const tenant = opts.spaces.tenant(c.tenantId);
    const row = (await tenant
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', uuidToBin(appointmentId))
      .executeTakeFirst()) as AppointmentRow | undefined;

    if (!row) throw new AppError('scheduling.appointment_not_found', 404);
    const branchId = binToUuid(row.branch_id);
    if (!reachesBranch(c, branchId)) throw new AppError('authz.forbidden', 403);

    const meta = await resolveDisplayMeta(
      { ports: opts.ports, projections: opts.spaces.projections },
      { tenantId: c.tenantId, row },
    );
    return buildStaffAppointmentView(tenant, row, meta, {
      canViewBranchNote: reachesBranch(c, branchId),
      noteCrypto: opts.getNoteCrypto(),
    });
  });

  app.get<{ Params: { appointment_id: string } }>('/v1/tenant/appointments/:appointment_id/history', async (req) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, VIEW_OTHERS_ROLES);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    return getAppointmentHistory(opts.spaces.tenant(c.tenantId), { caller: c, appointmentId });
  });

  app.post<{ Params: { appointment_id: string } }>('/v1/tenant/appointments/:appointment_id/check-in', async (req, reply) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, ATTEND_ROLES);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(checkInBody, req.body ?? {}, '/body');

    const out = await idemStore.withIdempotency(c.tenantId, `checkin_${appointmentId}`, idem, 200, () =>
      checkInAppointment(
        { tenant: opts.spaces.tenant(c.tenantId), projections: opts.spaces.projections, ports: opts.ports, now: opts.now },
        {
          tenantId: c.tenantId,
          caller: c,
          appointmentId,
          recordedAtIso: body.recorded_at,
          recordedOffline: body.recorded_offline,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.post<{ Params: { appointment_id: string } }>('/v1/tenant/appointments/:appointment_id/check-out', async (req, reply) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, ATTEND_ROLES);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(checkOutBody, req.body ?? {}, '/body');

    const out = await idemStore.withIdempotency(c.tenantId, `checkout_${appointmentId}`, idem, 200, () =>
      checkOutAppointment(
        { tenant: opts.spaces.tenant(c.tenantId), projections: opts.spaces.projections, ports: opts.ports, now: opts.now },
        {
          tenantId: c.tenantId,
          caller: c,
          appointmentId,
          finalAmountCents: body.final_amount ? BigInt(body.final_amount.amount_cents) : null,
          recordedAtIso: body.recorded_at,
          recordedOffline: body.recorded_offline,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.post<{ Params: { appointment_id: string } }>('/v1/tenant/appointments/:appointment_id/no-show', async (req, reply) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, ATTEND_ROLES);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(reasonOptBody, req.body ?? {}, '/body');

    const out = await idemStore.withIdempotency(c.tenantId, `noshow_${appointmentId}`, idem, 200, () =>
      markAppointmentNoShow(
        { tenant: opts.spaces.tenant(c.tenantId), projections: opts.spaces.projections, ports: opts.ports, cache: opts.cache, now: opts.now },
        {
          tenantId: c.tenantId,
          caller: c,
          appointmentId,
          reason: body.reason,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.post<{ Params: { appointment_id: string } }>('/v1/tenant/appointments/:appointment_id/correct-no-show', async (req, reply) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, ATTEND_ROLES);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(correctNoShowBody, req.body, '/body');

    const out = await idemStore.withIdempotency(c.tenantId, `correctNoshow_${appointmentId}`, idem, 200, () =>
      correctAppointmentNoShow(
        { tenant: opts.spaces.tenant(c.tenantId), projections: opts.spaces.projections, ports: opts.ports, cache: opts.cache, now: opts.now },
        {
          tenantId: c.tenantId,
          caller: c,
          appointmentId,
          targetState: body.target_state,
          reason: body.reason,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.post<{ Params: { appointment_id: string } }>('/v1/tenant/appointments/:appointment_id/reschedule', async (req, reply) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, CANCEL_ROLES);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(staffRescheduleBody, req.body, '/body');

    const out = await idemStore.withIdempotency(c.tenantId, `staffResched_${appointmentId}`, idem, 200, () =>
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
          actorType: 'staff',
          actorId: c.accountId,
          tenantId: c.tenantId,
          caller: c,
          startIso: body.start,
          professionalId: body.professional_id,
          reason: body.reason,
          override: body.override ?? undefined,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.post<{ Params: { appointment_id: string } }>('/v1/tenant/appointments/:appointment_id/cancel', async (req, reply) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, CANCEL_ROLES);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(requiredReasonBody, req.body, '/body');

    const out = await idemStore.withIdempotency(c.tenantId, `staffCancel_${appointmentId}`, idem, 200, () =>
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
          actorType: 'staff',
          actorId: c.accountId,
          tenantId: c.tenantId,
          caller: c,
          reason: body.reason,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });

  app.post<{ Params: { appointment_id: string } }>('/v1/tenant/appointments/:appointment_id/change-professional', async (req, reply) => {
    const c = tenantCaller(req, opts.gatewayToken());
    assertFlag(c.tenantId);
    assertRoles(c, REASSIGN_ROLES);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(changeProBody, req.body, '/body');

    const out = await idemStore.withIdempotency(c.tenantId, `changePro_${appointmentId}`, idem, 200, () =>
      changeAppointmentProfessional(
        {
          tenant: opts.spaces.tenant(c.tenantId),
          projections: opts.spaces.projections,
          ports: opts.ports,
          getRedis: opts.getRedis,
          cache: opts.cache,
          now: opts.now,
        },
        {
          tenantId: c.tenantId,
          caller: c,
          appointmentId,
          professionalId: body.professional_id,
          reason: body.reason,
          correlationId: currentContext()?.correlation_id ?? req.id,
        },
      ),
    );
    return reply.status(out.status).send(out.body);
  });
}
