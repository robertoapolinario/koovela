import { PspUnavailableError, type PaymentProvider } from '@koovela/platform-payments';
import { AppError } from '@koovela/platform-errors';
import { trustedActor, trustedRoles, trustedTenant } from '@koovela/platform-tenancy';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import type { WorkforceSelfPort } from '../clients/workforce.ts';
import { changeBankAccount, payeeOwnerOf, registerPayee } from '../payees/payees.ts';

const bankAccountSchema = z.object({
  bank_code: z.string().min(3).max(8),
  branch: z.string().min(1).max(10),
  account: z.string().min(1).max(20),
  account_digit: z.string().max(4).optional(),
  type: z.enum(['checking', 'savings']),
});

const STEP_UP_MAX_AGE_SECONDS = 300;

function isStepUpFresh(authTime: number, now: Date): boolean {
  const nowSec = Math.floor(now.getTime() / 1000);
  return (
    typeof authTime === 'number' &&
    Number.isFinite(authTime) &&
    authTime > 0 &&
    nowSec - authTime <= STEP_UP_MAX_AGE_SECONDS
  );
}

function requirePayeeActor(req: FastifyRequest, gatewayToken: string | undefined, allowedRoles: readonly string[]) {
  const actor = trustedActor(req.headers, gatewayToken);
  const tenantId = trustedTenant(req.headers, gatewayToken);
  if (!actor || !tenantId || !actor.tenant_id || actor.tenant_id !== tenantId) {
    throw new AppError('platform.unauthorized', 401);
  }
  const roles = trustedRoles(req.headers, gatewayToken);
  const isSupportSession =
    actor.kind === 'support' || Boolean(actor.support_session_id) || roles.includes('support');
  if (isSupportSession || !roles.some((r) => allowedRoles.includes(r))) {
    throw new AppError('platform.forbidden', 403);
  }
  const reqId = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'] : req.id;
  const corrId = typeof req.headers['x-correlation-id'] === 'string' ? req.headers['x-correlation-id'] : reqId;
  return {
    tenantId,
    actorId: actor.subject_id,
    authTime: actor.auth_time,
    roles,
    profile: (roles.includes('owner') ? 'owner' : 'professional') as 'owner' | 'professional',
    ip: req.ip,
    requestId: reqId,
    correlationId: corrId,
  };
}

export function registerPayeeRoutes(
  app: FastifyInstance,
  opts: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    readonly tenantDb: (tenantId: string) => Kysely<any>;
    readonly provider: PaymentProvider;
    readonly workforce?: WorkforceSelfPort | undefined;
    readonly gatewayToken: () => string | undefined;
    readonly now?: (() => Date) | undefined;
  },
): void {
  const resolveOwnProfessionalId = async (
    req: FastifyRequest,
    actor: { readonly tenantId: string; readonly actorId: string },
  ): Promise<string | null> => {
    if (!opts.workforce) return actor.actorId;
    return opts.workforce.getOwnProfessionalId({
      tenantId: actor.tenantId,
      headers: req.headers,
    });
  };
  app.post('/v1/tenant/payees', async (req, reply) => {
    const actor = requirePayeeActor(req, opts.gatewayToken(), ['owner', 'professional']);
    const parsed = z
      .object({
        level: z.enum(['business', 'branch', 'professional']).default('business'),
        owner_ref: z.string().min(1),
        holder_kind: z.enum(['pf', 'pj']),
        holder_name: z.string().min(2),
        holder_document: z.string().min(11).max(18),
        bank_account: bankAccountSchema,
      })
      .safeParse(req.body);
    if (!parsed.success) throw new AppError('platform.validation', 422);
    const body = parsed.data;

    // Professional can only register their own professional-level payee.
    if (!actor.roles.includes('owner')) {
      if (body.level !== 'professional') {
        throw new AppError('platform.forbidden', 403);
      }
      const ownProId = await resolveOwnProfessionalId(req, actor);
      if (ownProId === null || body.owner_ref !== ownProId) {
        throw new AppError('platform.forbidden', 403);
      }
    }

    const res = await registerPayee(opts.tenantDb(actor.tenantId), opts.provider, {
      tenantId: actor.tenantId,
      level: body.level,
      ownerRef: body.owner_ref,
      holderKind: body.holder_kind,
      holderName: body.holder_name,
      holderDocument: body.holder_document,
      bankAccount: body.bank_account,
      actor: {
        id: actor.actorId,
        profile: actor.profile,
        ip: actor.ip,
        requestId: actor.requestId,
        correlationId: actor.correlationId,
      },
    }).catch((err: unknown) => {
      if (err instanceof PspUnavailableError) throw new AppError('payments.psp_unavailable', 503, { cause: err });
      throw err;
    });
    return reply.status(201).send(res);
  });

  app.put('/v1/tenant/payees/:payee_id/bank-account', async (req) => {
    const actor = requirePayeeActor(req, opts.gatewayToken(), ['owner', 'professional']);
    const pParsed = z.object({ payee_id: z.string().min(1) }).safeParse(req.params);
    if (!pParsed.success) throw new AppError('platform.validation', 422);
    const p = pParsed.data;
    const bParsed = z.object({ bank_account: bankAccountSchema }).safeParse(req.body);
    if (!bParsed.success) throw new AppError('platform.validation', 422);
    const body = bParsed.data;
    const db = opts.tenantDb(actor.tenantId);

    // Professional can only update their own professional-level payee (404 first for tenant isolation).
    if (!actor.roles.includes('owner')) {
      const target = await db
        .selectFrom('payments_payee')
        .select(['id', 'level', 'owner_ref', 'owner_id'])
        .where('id', '=', p.payee_id)
        .executeTakeFirst();
      if (!target) throw new AppError('platform.not_found', 404);
      if (target.level !== 'professional') {
        throw new AppError('platform.forbidden', 403);
      }
      const ownProId = await resolveOwnProfessionalId(req, actor);
      if (ownProId === null || payeeOwnerOf(target) !== ownProId) {
        throw new AppError('platform.forbidden', 403);
      }
    }

    const now = opts.now ? opts.now() : new Date();
    const reauth = isStepUpFresh(actor.authTime, now);

    return changeBankAccount(db, {
      tenantId: actor.tenantId,
      payeeId: p.payee_id,
      bankAccount: body.bank_account,
      reauthenticated: reauth,
      actor: {
        id: actor.actorId,
        profile: actor.profile,
        ip: actor.ip,
        requestId: actor.requestId,
        correlationId: actor.correlationId,
      },
    });
  });

  app.get('/v1/tenant/payees', async (req) => {
    const actor = requirePayeeActor(req, opts.gatewayToken(), ['owner', 'manager', 'finance_ops', 'professional']);
    const rows = await opts
      .tenantDb(actor.tenantId)
      .selectFrom('payments_payee')
      .select(['id', 'level', 'owner_ref', 'owner_id', 'psp_recipient_ref', 'state', 'reject_reason', 'verified_at'])
      .execute();
    const canViewAll = actor.roles.some((r) => r === 'owner' || r === 'manager' || r === 'finance_ops');
    let filtered = rows;
    if (!canViewAll) {
      const ownProId = await resolveOwnProfessionalId(req, actor);
      filtered = ownProId
        ? rows.filter((r) => r.level === 'professional' && payeeOwnerOf(r) === ownProId)
        : [];
    }
    // O contrato segue com `owner_ref`: vem da coluna nova (36) ou da antiga (26), sem expor `owner_id`.
    return { items: filtered.map(({ owner_id, ...r }) => ({ ...r, owner_ref: payeeOwnerOf({ owner_id, owner_ref: r.owner_ref }) })) };
  });
}
