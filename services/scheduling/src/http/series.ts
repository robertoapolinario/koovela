import { AppError } from '@koovela/platform-errors';
import { binToUuid, trustedActor, uuidToBin } from '@koovela/platform-tenancy';
import { currentContext } from '@koovela/platform-tenant-context';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import { resolveConsumerAppointmentTenant } from '../projections/consumer-index.ts';
import { chooseAlternative, type OccurrenceActor } from '../series/choose-alternative.ts';
import { changeSeriesPayment } from '../series/change-payment.ts';
import { createSeries, type CreateSeriesInput } from '../series/create.ts';
import { changeOccurrences, type ChangeScopeInput } from '../series/scope.ts';
import { endSeries, pauseSeries, resumeSeries, transferProfessional } from '../series/lifecycle.ts';
import type { MaterializerDeps } from '../series/materializer.ts';
import { withDisplay, type SeriesListItem } from '../series/display.ts';
import { listProfessionalSeriesMarks, type SeriesMarkView } from '../series/marks.ts';
import type { PaymentChoice } from '../series/payment.ts';
import { getSeriesSettings, updateSeriesSettings, type SeriesSettingsInput, type SeriesSettingsView } from '../series/settings.ts';
import { listBranchSeries, listConsumerSeries, type SeriesView } from '../series/view.ts';
import type { Caller } from '../context.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { assertRoles, tenantCaller } from './caller.ts';
import { createIdempotencyStore } from './idempotency.ts';
import { parseWith } from './problem.ts';

const uuid = z.uuid();
const idemHeader = z.string().min(1).max(128);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** `SeriesInput` do contrato series.openapi.yaml. */
export const seriesInputSchema = z
  .strictObject({
    frequency: z.enum(['weekly', 'every_2_weeks', 'every_3_weeks', 'every_4_weeks', 'monthly_by_weekday_position']),
    month_position: z.union([z.number().int().min(1).max(4), z.literal('last')]).optional(),
    ends: z.enum(['after_n', 'on_date', 'never']),
    after_n: z.number().int().min(2).max(52).optional(),
    on_date: isoDate.optional(),
    payment_mode: z.enum(['deposit_per_occurrence', 'package', 'on_site']),
    package_account_id: uuid.optional(),
    authorize_auto_charge: z.boolean().optional(),
  })
  .refine((v) => v.ends !== 'after_n' || v.after_n !== undefined, { path: ['after_n'], message: 'after_n obrigatório' })
  .refine((v) => v.ends !== 'on_date' || v.on_date !== undefined, { path: ['on_date'], message: 'on_date obrigatório' });

const staffCreateSchema = z.object({ appointment_id: uuid }).passthrough();

const commandBody = z
  .object({
    until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    professional_id: uuid.optional(),
    from_sequence: z.number().int().min(1).optional(),
    fees_ack: z.boolean().optional(),
    without_fees: z.boolean().optional(),
    payment_mode: z.enum(['deposit_per_occurrence', 'package', 'on_site']).optional(),
    package_account_id: uuid.optional(),
    authorize_auto_charge: z.boolean().optional(),
  })
  .strict();

const occurrenceBody = z.object({
  scope: z.enum(['this', 'this_and_following', 'whole_series']),
  start: z.iso.datetime({ offset: true }).optional(),
  professional_id: uuid.optional(),
  alternative_index: z.number().int().min(0).max(2).optional(),
  keep_own_time_occurrences: z.boolean().optional(),
  fees_ack: z.boolean().optional(),
});

const branchQuery = z.strictObject({
  branch_id: uuid,
  state: z.enum(['active', 'paused', 'paused_for_no_shows', 'awaiting_payment', 'ended']).optional(),
  professional_id: uuid.optional(),
  in_conflict: z.enum(['true', 'false']).optional(),
});

const settingsBody = z
  .strictObject({
    business_id: uuid,
    consumer_create_allowed: z.boolean().optional(),
    no_show_pause_threshold: z.number().int().min(1).max(5).optional(),
  })
  .refine((v) => v.consumer_create_allowed !== undefined || v.no_show_pause_threshold !== undefined, { message: 'informe ao menos um campo' });

/** Configuração das séries do negócio (T047); injetável para o teste de contrato. */
export interface SeriesSettingsOps {
  read(tenantId: string, businessId: string): Promise<SeriesSettingsView>;
  update(caller: Caller, input: SeriesSettingsInput): Promise<SeriesSettingsView>;
}

/** Operações da série usadas pelas rotas; injetáveis para o teste de contrato. */
export interface SeriesOps {
  create(tenantId: string, input: CreateSeriesInput): Promise<SeriesView>;
  listMine(consumerId: string): Promise<readonly SeriesListItem[]>;
  listBranch(tenantId: string, q: { branchId: string; state?: SeriesView['state'] | undefined; professionalId?: string | undefined; inConflict?: boolean | undefined }): Promise<readonly SeriesView[]>;
  resolveAppointmentTenant(consumerId: string, appointmentId: string): Promise<string | null>;
  /** Tenant da série do consumidor (projeção dos agendamentos da série). */
  resolveSeriesTenant(consumerId: string, seriesId: string): Promise<string | null>;
  chooseAlternative(tenantId: string, input: { seriesId: string; sequence: number; alternativeIndex: number; actor: OccurrenceActor; correlationId: string }): Promise<SeriesView>;
  changeOccurrences(tenantId: string, input: Omit<ChangeScopeInput, 'tenantId'>): Promise<SeriesView>;
  command(tenantId: string, input: SeriesCommandInput): Promise<SeriesView>;
}

export interface SeriesCommandInput {
  readonly seriesId: string;
  readonly command: 'pause' | 'resume' | 'end' | 'transfer-professional' | 'change-payment';
  readonly until?: string | undefined;
  readonly professionalId?: string | undefined;
  readonly fromSequence?: number | undefined;
  readonly feesAck?: boolean | undefined;
  /** `end` sem custo depois do aviso de mudança de preço ou política (T040; D59). */
  readonly withoutFees?: boolean | undefined;
  /** `change-payment` (T043; REQ-SER-044). */
  readonly payment?: PaymentChoice | undefined;
  readonly actor: OccurrenceActor;
  readonly correlationId: string;
}

export interface SeriesRoutesOptions {
  readonly spaces: SchedulingSpaces;
  readonly ports: SchedulingPorts;
  readonly getRedis: () => Promise<Redis | null>;
  readonly cache?: FreeTimeCache | undefined;
  readonly gatewayToken: () => string | undefined;
  readonly releaseSeriesOn: (ctx: { readonly tenantId?: string | undefined }) => boolean;
  readonly now?: (() => Date) | undefined;
  readonly ops?: SeriesOps | undefined;
  readonly settingsOps?: SeriesSettingsOps | undefined;
  /** Marca "série n/N" na agenda do profissional (K01, KD1; T048). */
  readonly listMarks?: ((caller: Caller) => Promise<readonly SeriesMarkView[]>) | undefined;
}

export function defaultSeriesOps(opts: SeriesRoutesOptions): SeriesOps {
  const deps = (tenantId: string): MaterializerDeps => ({
    tenant: opts.spaces.tenant(tenantId),
    projections: opts.spaces.projections,
    ports: opts.ports,
    getRedis: opts.getRedis,
    cache: opts.cache,
    now: opts.now,
  });
  const consumerTenants = async (consumerId: string): Promise<string[]> => {
    const rows = await opts.spaces.projections
      .selectFrom('scheduling_consumer_appointments_index')
      .select('tenant_id')
      .distinct()
      .where('consumer_id', '=', uuidToBin(consumerId))
      .execute();
    return rows.flatMap((r) => (r.tenant_id ? [binToUuid(r.tenant_id)] : []));
  };
  return {
    create: (tenantId, input) => createSeries(deps(tenantId), input),
    async listMine(consumerId) {
      const out: SeriesListItem[] = [];
      for (const tenantId of await consumerTenants(consumerId)) {
        if (!opts.releaseSeriesOn({ tenantId })) continue;
        out.push(...(await withDisplay(deps(tenantId), tenantId, await listConsumerSeries(opts.spaces.tenant(tenantId), consumerId))));
      }
      return out;
    },
    listBranch: (tenantId, q) => listBranchSeries(opts.spaces.tenant(tenantId), q),
    async resolveAppointmentTenant(consumerId, appointmentId) {
      return (await resolveConsumerAppointmentTenant(opts.spaces.projections, consumerId, appointmentId))?.tenant_id ?? null;
    },
    async resolveSeriesTenant(consumerId, seriesId) {
      for (const tenantId of await consumerTenants(consumerId)) {
        const row = await opts.spaces
          .tenant(tenantId)
          .selectFrom('scheduling_series')
          .select('series_id')
          .where('series_id', '=', uuidToBin(seriesId))
          .where('consumer_id', '=', uuidToBin(consumerId))
          .executeTakeFirst()
          .catch(() => undefined);
        if (row) return tenantId;
      }
      return null;
    },
    chooseAlternative: (tenantId, input) => chooseAlternative(deps(tenantId), { tenantId, ...input }),
    changeOccurrences: (tenantId, input) => changeOccurrences(deps(tenantId), { tenantId, ...input }),
    command: (tenantId, input) => {
      const d = deps(tenantId);
      const base = { tenantId, seriesId: input.seriesId, actor: input.actor, correlationId: input.correlationId };
      switch (input.command) {
        case 'pause':
          return pauseSeries(d, { ...base, until: input.until!, feesAck: input.feesAck });
        case 'resume':
          return resumeSeries(d, base);
        case 'end':
          return endSeries(d, { ...base, feesAck: input.feesAck, withoutFees: input.withoutFees });
        case 'transfer-professional':
          return transferProfessional(d, { ...base, professionalId: input.professionalId!, fromSequence: input.fromSequence! });
        case 'change-payment':
          return changeSeriesPayment(d, { ...base, ...input.payment! });
      }
    },
  };
}

function defaultSettingsOps(opts: SeriesRoutesOptions): SeriesSettingsOps {
  const deps = (tenantId: string) => ({ tenant: opts.spaces.tenant(tenantId), tenancy: opts.ports.tenancy, now: opts.now });
  return {
    read: (tenantId, businessId) => getSeriesSettings(deps(tenantId), tenantId, businessId),
    update: (caller, input) => updateSeriesSettings(deps(caller.tenantId), caller, input),
  };
}

/**
 * Rotas de criação e listagem de séries (spec 013, T015; contrato series.openapi.yaml):
 * - `POST /v1/consumer/appointments/{appointment_id}/series` (`consumer.series.create`);
 * - `GET /v1/consumer/series` (`consumer.series.list`);
 * - `GET /v1/pro/series-marks` (`schedule.own.view`): vezes de série na agenda do profissional (T048);
 * - `GET /v1/tenant/series` (`scheduling.series.read`) e `POST /v1/tenant/series` (`scheduling.series.create`);
 * - `GET` e `PUT /v1/tenant/series/settings` (`scheduling.series.configure`, só o Proprietário; T047).
 */
export function registerSeriesRoutes(app: FastifyInstance, opts: SeriesRoutesOptions): void {
  const ops = opts.ops ?? defaultSeriesOps(opts);
  const settingsOps = opts.settingsOps ?? defaultSettingsOps(opts);
  const listMarks = opts.listMarks ?? ((caller: Caller) => listProfessionalSeriesMarks(opts.spaces.tenant(caller.tenantId), caller, opts.now?.() ?? new Date()));
  const idemStore = createIdempotencyStore(opts.getRedis);
  const correlation = (req: FastifyRequest): string => currentContext()?.correlation_id ?? req.id;

  const requireConsumer = (req: FastifyRequest): string => {
    const actor = trustedActor(req.headers, opts.gatewayToken());
    if (!actor || actor.kind !== 'consumer') throw new AppError('platform.unauthorized', 401);
    return actor.subject_id;
  };
  const assertFlag = (tenantId?: string): void => {
    if (!opts.releaseSeriesOn(tenantId ? { tenantId } : {})) throw new AppError('platform.not_found', 404);
  };

  app.post<{ Params: { appointment_id: string } }>('/v1/consumer/appointments/:appointment_id/series', async (req, reply) => {
    const consumerId = requireConsumer(req);
    const appointmentId = parseWith(uuid, req.params.appointment_id, '/params/appointment_id');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const rule = parseWith(seriesInputSchema, req.body, '/body');
    const tenantId = await ops.resolveAppointmentTenant(consumerId, appointmentId);
    if (!tenantId) throw new AppError('scheduling.appointment_not_found', 404);
    assertFlag(tenantId);
    const out = await idemStore.withIdempotency(consumerId, `series_${appointmentId}`, idem, 201, () =>
      ops.create(tenantId, { tenantId, appointmentId, creator: { kind: 'consumer', consumerId }, rule, correlationId: correlation(req) }),
    );
    return reply.status(out.status).send(out.body);
  });

  app.get('/v1/consumer/series', async (req) => {
    const consumerId = requireConsumer(req);
    return { items: await ops.listMine(consumerId) };
  });

  app.get('/v1/pro/series-marks', async (req) => {
    const caller = tenantCaller(req, opts.gatewayToken());
    assertRoles(caller, ['professional', 'receptionist', 'manager', 'owner', 'support']);
    assertFlag(caller.tenantId);
    return { items: await listMarks(caller) };
  });

  app.get('/v1/tenant/series', async (req) => {
    const caller = tenantCaller(req, opts.gatewayToken());
    assertRoles(caller, ['receptionist', 'manager', 'owner', 'support']);
    assertFlag(caller.tenantId);
    const q = parseWith(branchQuery, req.query, '/query');
    if (caller.branchScope !== null && !caller.branchScope.includes(q.branch_id)) throw new AppError('authz.forbidden', 403);
    const items = await ops.listBranch(caller.tenantId, {
      branchId: q.branch_id,
      state: q.state,
      professionalId: q.professional_id,
      inConflict: q.in_conflict === undefined ? undefined : q.in_conflict === 'true',
    });
    return { items };
  });

  app.get('/v1/tenant/series/settings', async (req) => {
    const caller = tenantCaller(req, opts.gatewayToken());
    assertRoles(caller, ['owner']);
    assertFlag(caller.tenantId);
    const q = parseWith(z.strictObject({ business_id: uuid }), req.query, '/query');
    return settingsOps.read(caller.tenantId, q.business_id);
  });

  app.put('/v1/tenant/series/settings', async (req) => {
    const caller = tenantCaller(req, opts.gatewayToken());
    assertRoles(caller, ['owner']);
    assertFlag(caller.tenantId);
    return settingsOps.update(caller, parseWith(settingsBody, req.body, '/body'));
  });

  app.post('/v1/tenant/series', async (req, reply) => {
    const caller = tenantCaller(req, opts.gatewayToken());
    assertRoles(caller, ['receptionist', 'manager', 'owner', 'support']);
    if (caller.roles.includes('support') && !caller.supportSessionId) throw new AppError('authz.forbidden', 403);
    assertFlag(caller.tenantId);
    const { appointment_id, ...rest } = parseWith(staffCreateSchema, req.body, '/body');
    const rule = parseWith(seriesInputSchema, rest, '/body');
    const series = await ops.create(caller.tenantId, {
      tenantId: caller.tenantId,
      appointmentId: appointment_id,
      creator: { kind: 'staff', caller },
      rule,
      correlationId: caller.correlationId,
    });
    return reply.status(201).send(series);
  });

  /**
   * `changeOccurrence` (US2 e US3): escolher alternativa, remarcar ou cancelar com alcance explícito
   * (REQ-SER-030). Consumidor dono da série ou equipe da filial (Recepção e acima).
   */
  app.post<{ Params: { series_id: string; sequence: string; action: string } }>('/v1/series/:series_id/occurrences/:sequence/:action', async (req, reply) => {
    const seriesId = parseWith(uuid, req.params.series_id, '/params/series_id');
    const sequence = parseWith(z.coerce.number().int().min(1), req.params.sequence, '/params/sequence');
    const action = parseWith(z.enum(['reschedule', 'cancel', 'choose-alternative']), req.params.action, '/params/action');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(occurrenceBody, req.body, '/body');
    if (action === 'choose-alternative') {
      if (body.scope !== 'this') throw new AppError('series.scope_required', 409);
      if (body.alternative_index === undefined) throw new AppError('series.alternative_not_found', 422);
    }
    if (action === 'reschedule' && !body.start) throw new AppError('series.start_required', 422);

    const actor = trustedActor(req.headers, opts.gatewayToken());
    if (!actor) throw new AppError('platform.unauthorized', 401);
    let tenantId: string;
    let who: OccurrenceActor;
    let scopeKey: string;
    let correlationId: string;
    if (actor.kind === 'consumer') {
      const resolved = await ops.resolveSeriesTenant(actor.subject_id, seriesId);
      if (!resolved) throw new AppError('series.not_found', 404);
      tenantId = resolved;
      who = { kind: 'consumer', consumerId: actor.subject_id };
      scopeKey = actor.subject_id;
      correlationId = correlation(req);
    } else {
      const caller = tenantCaller(req, opts.gatewayToken());
      assertRoles(caller, ['receptionist', 'manager', 'owner', 'support']);
      tenantId = caller.tenantId;
      who = { kind: 'staff', caller };
      scopeKey = caller.accountId;
      correlationId = caller.correlationId;
    }
    assertFlag(tenantId);

    const run = () =>
      action === 'choose-alternative'
        ? ops.chooseAlternative(tenantId, { seriesId, sequence, alternativeIndex: body.alternative_index!, actor: who, correlationId })
        : ops.changeOccurrences(tenantId, {
            seriesId,
            sequence,
            action,
            scope: body.scope,
            start: body.start,
            professionalId: body.professional_id,
            keepOwnTime: body.keep_own_time_occurrences,
            feesAck: body.fees_ack,
            actor: who,
            correlationId,
          });
    const out = await idemStore.withIdempotency(scopeKey, `occ_${action}_${seriesId}_${sequence}`, idem, 200, run);
    return reply.status(out.status).send(out.body);
  });

  /**
   * `seriesCommand` (spec 013 US4, T030; REQ-SER-040 a 042): pausar até uma data (≤ 90 dias), retomar,
   * encerrar, trocar a forma de pagamento (REQ-SER-044) e passar a outro profissional (só a equipe).
   */
  app.post<{ Params: { series_id: string; command: string } }>('/v1/series/:series_id/:command', async (req, reply) => {
    const seriesId = parseWith(uuid, req.params.series_id, '/params/series_id');
    const command = parseWith(z.enum(['pause', 'resume', 'end', 'transfer-professional', 'change-payment']), req.params.command, '/params/command');
    const idem = parseWith(idemHeader, req.headers['idempotency-key'], '/headers/idempotency-key');
    const body = parseWith(commandBody, req.body ?? {}, '/body');
    if (command === 'pause' && !body.until) throw new AppError('series.pause_invalid', 422);
    if (command === 'transfer-professional' && (!body.professional_id || body.from_sequence === undefined)) throw new AppError('validation.failed', 400);

    if (command === 'change-payment' && !body.payment_mode) throw new AppError('validation.failed', 400);

    const actor = trustedActor(req.headers, opts.gatewayToken());
    if (!actor) throw new AppError('platform.unauthorized', 401);
    let tenantId: string;
    let who: OccurrenceActor;
    let scopeKey: string;
    let correlationId: string;
    if (actor.kind === 'consumer') {
      if (command === 'transfer-professional') throw new AppError('authz.forbidden', 403);
      const resolved = await ops.resolveSeriesTenant(actor.subject_id, seriesId);
      if (!resolved) throw new AppError('series.not_found', 404);
      tenantId = resolved;
      who = { kind: 'consumer', consumerId: actor.subject_id };
      scopeKey = actor.subject_id;
      correlationId = correlation(req);
    } else {
      const caller = tenantCaller(req, opts.gatewayToken());
      assertRoles(caller, ['receptionist', 'manager', 'owner', 'support']);
      tenantId = caller.tenantId;
      who = { kind: 'staff', caller };
      scopeKey = caller.accountId;
      correlationId = caller.correlationId;
    }
    assertFlag(tenantId);

    const out = await idemStore.withIdempotency(scopeKey, `series_${command}_${seriesId}`, idem, 200, () =>
      ops.command(tenantId, {
        seriesId,
        command,
        until: body.until,
        professionalId: body.professional_id,
        fromSequence: body.from_sequence,
        feesAck: body.fees_ack,
        withoutFees: body.without_fees,
        payment: body.payment_mode
          ? { payment_mode: body.payment_mode, package_account_id: body.package_account_id, authorize_auto_charge: body.authorize_auto_charge }
          : undefined,
        actor: who,
        correlationId,
      }),
    );
    return reply.status(out.status).send(out.body);
  });
}
