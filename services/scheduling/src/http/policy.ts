import { evaluatePolicy } from '@koovela/domain-policy';
import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, trustedActor, trustedRoles, uuidToBin } from '@koovela/platform-tenancy';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { packageSessionOf } from '../appointments/package-sessions.ts';
import { parseFrozen } from '../appointments/transition.ts';
import type { TenancyPort } from '../clients/tenancy.ts';
import { DOMAIN } from '../domain.ts';
import { requestUuid } from '../events.ts';
import { consumerRescheduleCount } from '../policy/app-actions.ts';
import { configurePolicy } from '../policy/configure.ts';
import { policyVersionOf, resolveBusinessHealth } from '../policy/consequence.ts';
import { getNoShowCounter } from '../policy/counter.ts';
import { renderPolicyDisplayText } from '../policy/display-text.ts';
import { decideDispute, listDisputes, openDispute } from '../policy/disputes.ts';
import { waivePolicyFee } from '../policy/fees.ts';
import { DEFAULT_ALLOWED_FEE_FORMS, getAllowedFeeForms, setAllowedFeeForms } from '../policy/settings.ts';
import { getActivePolicyVersionAt, listPolicyVersions } from '../policy/versions.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { assertRoles, tenantCaller } from './caller.ts';

const uuid = z.string().uuid();
const feeFormEnum = z.enum(['retain_deposit', 'retain_deposit_and_charge_card', 'record_only']);

const policyInputSchema = z.object({
  business_id: uuid,
  free_cancel_hours: z.number().int().min(0).max(168),
  free_reschedule_hours: z.number().int().min(0).max(168).default(0),
  reschedule_limit: z.number().int().min(0).max(5).nullable().optional(),
  // eslint-disable-next-line koovela/no-number-money -- percentual inteiro 0-100
  late_cancel_fee_pct: z.number().int().min(0).max(100).default(0),
  // eslint-disable-next-line koovela/no-number-money -- percentual inteiro 0-100
  no_show_fee_pct: z.number().int().min(0).max(100),
  grace_minutes: z.number().int().min(5).max(60),
  block_app_cancel_outside_window: z.boolean().optional().default(false),
  fee_form: feeFormEnum,
  deposit: z
    .object({
      kind: z.enum(['percent', 'fixed']),
      value: z.number().int().min(0),
      payment_minutes: z.number().int().min(5).max(30),
    })
    .optional(),
  service_deposit_modes: z
    .array(z.object({ service_id: uuid, mode: z.enum(['none', 'all', 'new_or_recent_no_show']) }))
    .optional(),
  require_deposit_after_no_shows: z.number().int().min(1).max(5).nullable().optional(),
  exceptions: z
    .array(
      z.object({
        target_kind: z.enum(['service', 'consumer']),
        target_id: uuid,
        scope: z.enum(['fee', 'deposit', 'both']),
      }),
    )
    .optional(),
  valid_from: z.string().datetime().optional(),
  is_health: z.boolean().optional(),
});

export function registerPolicyRoutes(
  app: FastifyInstance,
  opts: {
    readonly spaces: SchedulingSpaces;
    readonly tenancy?: TenancyPort | undefined;
    readonly gatewayToken: () => string | undefined;
    readonly assertFlag: (req: FastifyRequest, tenantId?: string) => void;
    readonly now?: (() => Date) | undefined;
  },
): void {
  const nowFn = opts.now ?? (() => new Date());

  app.get('/v1/tenant/policy', async (req) => {
    const actor = tenantCaller(req, opts.gatewayToken());
    assertRoles(actor, ['professional', 'receptionist', 'manager', 'owner', 'finance_ops', 'support']);
    opts.assertFlag(req, actor.tenantId);
    const q = z.object({ business_id: uuid }).parse(req.query);
    const db = opts.spaces.tenant(actor.tenantId);
    const active = await getActivePolicyVersionAt(db, q.business_id, nowFn());
    const versions = await listPolicyVersions(db, q.business_id);
    let allowedFeeForms = DEFAULT_ALLOWED_FEE_FORMS;
    try {
      allowedFeeForms = (await getAllowedFeeForms(opts.spaces.platform)).allowed_forms;
    } catch (err) {
      req.log.warn({ err, tenant_id: actor.tenantId }, 'scheduling.policy.fee_forms_read_failed');
    }
    return {
      active,
      scheduled: versions.filter((v) => v.status === 'scheduled'),
      allowed_fee_forms: allowedFeeForms,
    };
  });

  app.put('/v1/tenant/policy', async (req) => {
    const actor = tenantCaller(req, opts.gatewayToken());
    assertRoles(actor, ['owner']);
    opts.assertFlag(req, actor.tenantId);
    const body = policyInputSchema.parse(req.body);
    const db = opts.spaces.tenant(actor.tenantId);
    const ver = await configurePolicy(db, {
      tenantId: actor.tenantId,
      businessId: body.business_id,
      authorId: actor.accountId,
      ip: req.ip,
      requestId: actor.requestId,
      correlationId: actor.correlationId,
      isHealth: Boolean(body.is_health),
      freeCancelHours: body.free_cancel_hours,
      freeRescheduleHours: body.free_reschedule_hours,
      rescheduleLimit: body.reschedule_limit ?? null,
      lateCancelFeePct: body.late_cancel_fee_pct,
      noShowFeePct: body.no_show_fee_pct,
      graceMinutes: body.grace_minutes,
      blockAppCancelOutsideWindow: body.block_app_cancel_outside_window,
      feeForm: body.fee_form,
      depositKind: body.deposit?.kind,
      depositValue: body.deposit ? BigInt(body.deposit.value) : undefined,
      depositPaymentMinutes: body.deposit?.payment_minutes,
      requireDepositAfterNoShows: body.require_deposit_after_no_shows,
      serviceDepositModes: body.service_deposit_modes,
      exceptions: body.exceptions,
      validFrom: body.valid_from ? new Date(body.valid_from) : nowFn(),
    }, opts.spaces.platform);
    return ver;
  });

  app.post('/v1/tenant/policy/preview', async (req) => {
    const actor = tenantCaller(req, opts.gatewayToken());
    assertRoles(actor, ['professional', 'receptionist', 'manager', 'owner', 'finance_ops', 'support']);
    opts.assertFlag(req, actor.tenantId);
    const body = z
      .object({
        policy: policyInputSchema,
        example_price: z.object({ amount_cents: z.number().int().min(0), currency: z.literal('BRL') }).optional(),
      })
      .parse(req.body);
    return renderPolicyDisplayText({
      free_cancel_hours: body.policy.free_cancel_hours,
      free_reschedule_hours: body.policy.free_reschedule_hours,
      reschedule_limit: body.policy.reschedule_limit ?? null,
      late_cancel_fee_pct: body.policy.late_cancel_fee_pct,
      no_show_fee_pct: body.policy.no_show_fee_pct,
      grace_minutes: body.policy.grace_minutes,
      fee_form: body.policy.fee_form,
      is_health: body.policy.is_health,
      example_price_cents: body.example_price ? BigInt(body.example_price.amount_cents) : 100_00n,
    });
  });

  app.get('/v1/tenant/policy/history', async (req) => {
    const actor = tenantCaller(req, opts.gatewayToken());
    assertRoles(actor, ['professional', 'receptionist', 'manager', 'owner', 'finance_ops', 'support']);
    opts.assertFlag(req, actor.tenantId);
    const q = z.object({ business_id: uuid }).parse(req.query);
    const db = opts.spaces.tenant(actor.tenantId);
    const versions = await listPolicyVersions(db, q.business_id);
    return { items: versions };
  });

  app.get('/v1/tenant/policy/no-show-counter', async (req) => {
    const actor = tenantCaller(req, opts.gatewayToken());
    assertRoles(actor, ['professional', 'receptionist', 'manager', 'owner', 'finance_ops', 'support']);
    opts.assertFlag(req, actor.tenantId);
    const q = z.object({ business_id: uuid, consumer_id: uuid }).parse(req.query);
    const db = opts.spaces.tenant(actor.tenantId);
    return getNoShowCounter(db, q.business_id, q.consumer_id, nowFn());
  });

  app.post('/v1/tenant/fees/:fee_id/waive', async (req) => {
    const actor = tenantCaller(req, opts.gatewayToken());
    assertRoles(actor, ['manager', 'owner', 'finance_ops']);
    opts.assertFlag(req, actor.tenantId);
    const p = z.object({ fee_id: uuid }).parse(req.params);
    const body = z.object({ reason: z.string().min(5), decrement_counter: z.boolean().optional() }).parse(req.body);
    const db = opts.spaces.tenant(actor.tenantId);
    const profile = actor.roles.includes('owner') ? 'owner' : actor.roles.includes('finance_ops') ? 'finance_ops' : 'manager';
    return waivePolicyFee(db, {
      tenantId: actor.tenantId,
      feeId: p.fee_id,
      reason: body.reason,
      decrementCounter: body.decrement_counter,
      actor: {
        id: actor.accountId,
        profile,
        ip: req.ip,
        requestId: actor.requestId,
        correlationId: actor.correlationId,
      },
    });
  });

  app.get('/v1/tenant/disputes', async (req) => {
    const actor = tenantCaller(req, opts.gatewayToken());
    assertRoles(actor, ['receptionist', 'manager', 'owner']);
    opts.assertFlag(req, actor.tenantId);
    const q = z.object({ branch_id: uuid.optional(), state: z.string().optional() }).parse(req.query);
    const db = opts.spaces.tenant(actor.tenantId);
    const items = await listDisputes(db, { branchId: q.branch_id, state: q.state });
    return { items };
  });

  app.post('/v1/tenant/disputes/:dispute_id/decide', async (req) => {
    const actor = tenantCaller(req, opts.gatewayToken());
    assertRoles(actor, ['receptionist', 'manager', 'owner']);
    opts.assertFlag(req, actor.tenantId);
    const p = z.object({ dispute_id: uuid }).parse(req.params);
    const body = z.object({ decision: z.enum(['accept', 'reject']), response: z.string().max(500) }).parse(req.body);
    const db = opts.spaces.tenant(actor.tenantId);
    const profile = actor.roles.includes('owner') ? 'owner' : actor.roles.includes('manager') ? 'manager' : 'receptionist';
    return decideDispute(db, {
      tenantId: actor.tenantId,
      disputeId: p.dispute_id,
      decision: body.decision,
      response: body.response,
      actor: {
        id: actor.accountId,
        profile,
        ip: req.ip,
        requestId: actor.requestId,
        correlationId: actor.correlationId,
      },
    });
  });

  app.post('/v1/consumer/appointments/:appointment_id/disputes', async (req, reply) => {
    const actor = tenantCaller(req, opts.gatewayToken());
    assertRoles(actor, ['consumer']);
    opts.assertFlag(req, actor.tenantId);
    const p = z.object({ appointment_id: uuid }).parse(req.params);
    const body = z.object({ kind: z.enum(['fee', 'not_served']), text: z.string().min(1).max(500) }).parse(req.body);
    const db = opts.spaces.tenant(actor.tenantId);
    const res = await openDispute(db, {
      tenantId: actor.tenantId,
      appointmentId: p.appointment_id,
      consumerId: actor.accountId,
      kind: body.kind,
      text: body.text,
      correlationId: actor.correlationId,
      now: nowFn(),
    });
    return reply.status(201).send(res);
  });

  app.post('/v1/internal/scheduling/policy/evaluate', async (req) => {
    const tenantId = req.headers['x-tenant-id'];
    if (typeof tenantId !== 'string' || !tenantId) throw new AppError('platform.bad_request', 400);
    const body = z
      .object({
        appointment_id: uuid,
        at: z.string().datetime(),
        action: z.enum(['cancel', 'reschedule', 'no_show']).optional(),
      })
      .parse(req.body);

    const db = opts.spaces.tenant(tenantId);
    const appt = await db
      .selectFrom('scheduling_appointment')
      .selectAll()
      .where('appointment_id', '=', uuidToBin(body.appointment_id))
      .executeTakeFirst();
    if (!appt) throw new AppError('platform.not_found', 404);

    const at = new Date(body.at);
    const frozen = parseFrozen(appt.frozen);
    const rawDepositPaid = frozen.deposit_paid_cents;
    const depositPaidCents =
      typeof rawDepositPaid === 'string' && /^\d+$/.test(rawDepositPaid) ? BigInt(rawDepositPaid) : 0n;

    const ver = await policyVersionOf(db, appt, at);
    if (!ver) throw new AppError('platform.not_found', 404);

    const health = await resolveBusinessHealth(opts.tenancy, tenantId, binToUuid(appt.business_id));
    const counter = await getNoShowCounter(db, binToUuid(appt.business_id), binToUuid(appt.consumer_id), at);
    const ev = evaluatePolicy(
      ver,
      {
        appointment_id: body.appointment_id,
        service_id: binToUuid(appt.item_id),
        consumer_id: binToUuid(appt.consumer_id),
        start_at: new Date(appt.start_at),
        price_cents: BigInt(appt.price_snapshot_cents),
        deposit_paid_cents: depositPaidCents,
        reschedule_count: await consumerRescheduleCount(db, appt),
        is_package: packageSessionOf(frozen) !== null,
        is_health: health.isHealth,
        health_deposit_cents: health.healthDepositCents,
      },
      at,
      {
        no_show_count_12m: counter.count_12m,
        has_recent_no_show_90d: counter.has_recent_90d,
        is_new_consumer: false,
      },
      body.action ?? 'cancel',
    );

    return {
      policy_version_id: ev.policy_version_id,
      can_cancel: ev.can_cancel,
      can_reschedule: ev.can_reschedule,
      reschedules_left: ev.reschedules_left,
      free_until: ev.deadline_free_at.toISOString(),
      deposit_required: ev.deposit_required,
      deposit: { amount_cents: Number(ev.deposit_cents), currency: 'BRL' },
      consequence: {
        kind: ev.consequence.kind,
        fee: { amount_cents: Number(ev.consequence.fee_cents), currency: 'BRL' },
        retained: { amount_cents: Number(ev.consequence.retained_cents), currency: 'BRL' },
        refunded: { amount_cents: Number(ev.consequence.refunded_cents), currency: 'BRL' },
        form: ev.consequence.form,
      },
      display_text: ver.display_text,
    };
  });

  app.get('/v1/internal/scheduling/policy/fee-forms', async (_req) => {
    return getAllowedFeeForms(opts.spaces.platform);
  });

  app.put('/v1/ops/scheduling/fee-forms', async (req) => {
    const actor = trustedActor(req.headers, opts.gatewayToken());
    if (!actor) throw new AppError('platform.unauthorized', 401);
    const roles = trustedRoles(req.headers, opts.gatewayToken());
    if (actor.kind !== 'platform_admin' || !roles.includes('sre')) throw new AppError('authz.forbidden', 403);
    const body = z
      .object({
        allowed_forms: z.array(feeFormEnum).min(1),
        justification: z.string().trim().min(5).max(500),
      })
      .parse(req.body);
    const requestId = requestUuid(req.id);
    const correlationId = requestUuid(String(req.headers['x-correlation-id'] ?? requestId));
    return opts.spaces.platform.transaction().execute(async (trx) => {
      const saved = await setAllowedFeeForms(trx as never, body.allowed_forms, nowFn());
      await record(trx as never, DOMAIN, {
        category: 'management',
        action: 'ops.scheduling.fee_forms.update',
        result: 'allowed',
        actor: { id: actor.subject_id, profile: 'sre' },
        tenantId: null,
        target: { type: 'scheduling_policy_fee_forms', id: 'allowed_fee_forms' },
        justification: body.justification,
        ip: String(req.headers['x-koovela-client-ip'] ?? req.ip),
        requestId,
        correlationId,
        details: { allowed_forms: saved.allowed_forms },
      });
      return saved;
    });
  });
}
