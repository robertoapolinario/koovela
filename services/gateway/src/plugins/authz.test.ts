import Fastify, { type FastifyRequest } from 'fastify';
import { describe, expect, it } from 'vitest';
import { matrix, type AuthzContext } from '@koovela/platform-authz';
import { ROUTES } from '../../../../packages/platform/authz/src/generated/routes.ts';
import type { ActorContext } from '@koovela/platform-tenancy';
import { toProblem } from '@koovela/platform-errors';
import { validateAuditRecord, type AuditRecordV1 } from '@koovela/platform-audit';
import { authorizer, type AuthzDeps } from './authz.ts';

// T043 — plugin authz: ação da rota, 401/403/404, reautenticação ≤ 5 min; T045 — registro das ações `audit`.
const T = '0190f0a1-0000-7000-8000-00000000000a';
const NOW = 1_795_000_000_000;
const actor = (o: Partial<ActorContext> = {}): ActorContext => ({ kind: 'staff', subject_id: '0190f0a1-0000-7000-8000-0000000000c1', session_id: '0190f0a1-0000-7000-8000-0000000000d1', tenant_id: T, auth_time: NOW / 1000 - 60, ...o });

function deps(ctx: AuthzContext, fail = false): AuthzDeps & { records: { action: string; result: string }[]; full: AuditRecordV1[] } {
  const records: { action: string; result: string }[] = [];
  const full: AuditRecordV1[] = [];
  return {
    records,
    full,
    now: () => NOW,
    context: async () => ctx,
    async record(r) {
      if (fail) throw new Error('fora');
      validateAuditRecord(r);
      full.push(r);
      records.push({ action: r.action, result: r.result });
    },
  };
}

async function run(d: AuthzDeps, method: string, url: string, a: ActorContext | null) {
  const app = Fastify();
  app.decorateRequest('actor', null);
  app.addHook('onRequest', async (req) => {
    req.actor = a;
  });
  app.setErrorHandler((err, req, reply) => {
    const e = err as unknown as Parameters<typeof toProblem>[0];
    void reply.status(e.status ?? 500).send(toProblem(e, req.id, (k) => k));
  });
  const authorize = authorizer(d);
  app.all('/*', async (req: FastifyRequest) => {
    await authorize(req);
    return { ok: true };
  });
  return app.inject({ method: method as 'GET', url });
}

const owner: AuthzContext = { subject_id: 'p', tenant_id: T, roles: [{ role: 'owner', tenant_id: T }] };
const recep: AuthzContext = { subject_id: 'p', tenant_id: T, roles: [{ role: 'receptionist', tenant_id: T, branch_scope: ['b'] }] };
const INVITE = '/v1/tenant/team/invitations';

describe('authz na borda', () => {
  it('público passa sem credencial; rota fora do contrato e interna → 404', async () => {
    expect((await run(deps(owner), 'POST', '/v1/auth/otp/request', null)).statusCode).toBe(200);
    expect((await run(deps(owner), 'GET', '/v1/nao/existe', null)).statusCode).toBe(404);
    expect((await run(deps(owner), 'GET', '/v1/internal/identity/authz-context', actor())).statusCode).toBe(404);
  });

  it('sem credencial → 401; papel sem permissão → 403 authz.forbidden', async () => {
    expect((await run(deps(owner), 'POST', INVITE, null)).statusCode).toBe(401);
    const r = await run(deps(recep), 'POST', INVITE, actor());
    expect(r.statusCode).toBe(403);
    expect(r.json()).toMatchObject({ code: 'authz.forbidden' });
  });

  it('ação sensível exige autenticação há no máximo 5 min', async () => {
    expect((await run(deps(owner), 'POST', INVITE, actor())).statusCode).toBe(200);
    const old = await run(deps(owner), 'POST', INVITE, actor({ auth_time: NOW / 1000 - 301 }));
    expect(old.statusCode).toBe(403);
    expect(old.json()).toMatchObject({ code: 'identity.step_up_required' });
  });

  it('consumidor só no que é dele; equipe não alcança rota de consumidor', async () => {
    const consumer: AuthzContext = { subject_id: 'c', roles: [{ role: 'consumer' }] };
    expect((await run(deps(consumer), 'GET', '/v1/consumer/me', actor({ kind: 'consumer', tenant_id: undefined }))).statusCode).toBe(200);
    expect((await run(deps(owner), 'GET', '/v1/consumer/me', actor())).statusCode).toBe(403);
    expect((await run(deps(consumer), 'POST', INVITE, actor({ kind: 'consumer', tenant_id: undefined }))).statusCode).toBe(403);
  });

  it('spec 004: a permitida auditada fica com o domínio; a negada vai à trilha; trilha fora do ar → 503', async () => {
    const ok = deps(owner);
    expect((await run(ok, 'POST', INVITE, actor())).statusCode).toBe(200);
    expect(ok.records).toEqual([]);
    const denied = deps(recep);
    await run(denied, 'POST', INVITE, actor());
    expect(denied.records).toEqual([{ action: 'team.invite', result: 'denied' }]);
    expect(denied.full[0]).toMatchObject({ category: 'tenant_admin', source_domain: 'gateway', actor: { profile: 'receptionist' }, tenant_id: T });
    expect((await run(deps(recep, true), 'POST', INVITE, actor())).statusCode).toBe(503);
  });

  it('REQ-AUD-005/006: toda rota do contrato com ação auditada (fora as internas) registra a tentativa negada', async () => {
    const audited = ROUTES.filter((r) => matrix.actions[r.action]?.audit_category && matrix.actions[r.action]?.scope !== 'internal');
    expect(audited.length).toBeGreaterThan(5);
    const nobody: AuthzContext = { subject_id: 'p', tenant_id: T, roles: [] };
    for (const r of audited) {
      const d = deps(nobody);
      await run(d, r.method, r.path.replace(/\{[^}]+\}/g, '0190f0a1-0000-7000-8000-0000000000e1'), actor());
      expect(d.records, `${r.method} ${r.path}`).toEqual([{ action: r.action, result: 'denied' }]);
      expect(d.full[0]?.actor.profile).toBe('none');
    }
  });
});

describe('sessão de suporte na borda (spec 003, T073)', () => {
  const T2 = '0190f0a1-0000-7000-8000-00000000000a';
  const AGENT = '0190f0a1-0000-7000-8000-0000000000a9';
  const support = (readOnly = false): AuthzContext => ({ subject_id: AGENT, tenant_id: T2, support_session: true, read_only: readOnly, roles: [{ role: 'support' }] });
  const sActor = () => actor({ kind: 'support', tenant_id: T2, support_session_id: '0190f0a1-0000-7000-8000-0000000000f1' });

  it('cada requisição gera registro; só ações allow_in_support_session passam', async () => {
    const d = deps(support());
    expect((await run(d, 'GET', '/v1/tenant/support-sessions/active', sActor())).statusCode).toBe(403); // não é allow_in_support_session
    expect((await run(d, 'POST', INVITE, sActor())).statusCode).toBe(403); // papéis: proibido
    expect(d.records.map((r) => r.action)).toEqual(['support_session.banner', 'team.invite']);
    expect(d.records.every((r) => r.result === 'denied')).toBe(true);
    expect(d.full.map((r) => r.category)).toEqual(['support', 'tenant_admin']);
    expect(d.full.every((r) => r.actor.id === AGENT && r.actor.profile === 'support')).toBe(true);
    expect(d.full.every((r) => r.support_session_id === '0190f0a1-0000-7000-8000-0000000000f1')).toBe(true);
  });

  it('tenant suspenso: escrita negada mesmo em ação liberada; leitura passa', async () => {
    const { matrix: m } = await import('@koovela/platform-authz');
    // Rotas de agendamento chegam com a 009; aqui o can() decide sobre a matriz diretamente.
    const { can } = await import('@koovela/platform-authz');
    expect(can(m, support(true), 'appointment.create', { tenant_id: T2 })).toBe('allow');
    expect(can(m, support(true), 'care_note.read', { tenant_id: T2 })).toBe('forbidden');
    expect(can(m, support(true), 'payment.refund', { tenant_id: T2 })).toBe('forbidden');
    expect(can(m, support(true), 'payout.recipient.manage', { tenant_id: T2 })).toBe('forbidden');
  });
});

async function runWithScope(d: AuthzDeps, method: string, url: string, a: ActorContext) {
  const app = Fastify();
  app.decorateRequest('actor', null);
  app.addHook('onRequest', async (req) => {
    req.actor = a;
  });
  app.setErrorHandler((err, req, reply) => {
    const e = err as unknown as Parameters<typeof toProblem>[0];
    void reply.status(e.status ?? 500).send(toProblem(e, req.id, (k) => k));
  });
  const authorize = authorizer(d);
  app.all('/*', async (req: FastifyRequest) => {
    await authorize(req);
    return { branchScope: req.authzBranchScope ?? null };
  });
  return app.inject({ method: method as 'GET', url });
}

describe('alcance de filial na borda (R8)', () => {
  const B1 = '0190f0a1-0000-7000-8000-0000000000b1';
  const B2 = '0190f0a1-0000-7000-8000-0000000000b2';

  it('professional (null) + manager ([B1]) resulta em [B1], nunca rede inteira', async () => {
    const ctx: AuthzContext = {
      subject_id: 'p',
      tenant_id: T,
      roles: [
        { role: 'professional', tenant_id: T, branch_scope: null, grants: [] },
        { role: 'manager', tenant_id: T, branch_scope: [B1], grants: ['manager.billing.view'] },
      ],
    };
    const series = await runWithScope(deps(ctx), 'GET', '/v1/tenant/series', actor());
    expect(series.statusCode).toBe(200);
    expect(series.json()).toEqual({ branchScope: [B1] });

    const finance = await runWithScope(deps(ctx), 'GET', '/v1/tenant/finance/summary', actor());
    expect(finance.statusCode).toBe(200);
    expect(finance.json()).toEqual({ branchScope: [B1] });

    const branches = await runWithScope(deps(ctx), 'GET', '/v1/tenant/branches', actor());
    expect(branches.statusCode).toBe(200);
    expect(branches.json()).toEqual({ branchScope: [B1] });
  });

  it('o escopo vem apenas dos papéis que concedem a ação', async () => {
    const ctx: AuthzContext = {
      subject_id: 'p',
      tenant_id: T,
      roles: [
        { role: 'manager', tenant_id: T, branch_scope: [B1], grants: ['manager.billing.view'] },
        { role: 'receptionist', tenant_id: T, branch_scope: [B2], grants: [] },
      ],
    };
    const finance = await runWithScope(deps(ctx), 'GET', '/v1/tenant/finance/summary', actor());
    expect(finance.statusCode).toBe(200);
    expect(finance.json()).toEqual({ branchScope: [B1] });
  });

  it('Proprietário continua com null e dois vínculos de Gerente somam as filiais', async () => {
    const onlyOwner = await runWithScope(deps(owner), 'GET', '/v1/tenant/series', actor());
    expect(onlyOwner.statusCode).toBe(200);
    expect(onlyOwner.json()).toEqual({ branchScope: null });

    const ownerAndManager: AuthzContext = {
      subject_id: 'p',
      tenant_id: T,
      roles: [
        { role: 'owner', tenant_id: T, branch_scope: null },
        { role: 'manager', tenant_id: T, branch_scope: [B1] },
      ],
    };
    const both = await runWithScope(deps(ownerAndManager), 'GET', '/v1/tenant/series', actor());
    expect(both.statusCode).toBe(200);
    expect(both.json()).toEqual({ branchScope: null });

    const twoManagers: AuthzContext = {
      subject_id: 'p',
      tenant_id: T,
      roles: [
        { role: 'manager', tenant_id: T, branch_scope: [B1] },
        { role: 'manager', tenant_id: T, branch_scope: [B1, B2] },
      ],
    };
    const summed = await runWithScope(deps(twoManagers), 'GET', '/v1/tenant/series', actor());
    expect(summed.statusCode).toBe(200);
    expect(summed.json()).toEqual({ branchScope: [B1, B2] });
  });

  it('Colaborador sozinho continua com null nas ações que ele concede', async () => {
    const onlyPro: AuthzContext = {
      subject_id: 'p',
      tenant_id: T,
      roles: [{ role: 'professional', tenant_id: T, branch_scope: null, grants: [] }],
    };
    const branches = await runWithScope(deps(onlyPro), 'GET', '/v1/tenant/branches', actor());
    expect(branches.statusCode).toBe(200);
    expect(branches.json()).toEqual({ branchScope: null });

    const commissions = await runWithScope(deps(onlyPro), 'GET', '/v1/pro/commissions', actor());
    expect(commissions.statusCode).toBe(200);
    expect(commissions.json()).toEqual({ branchScope: null });
  });
});
