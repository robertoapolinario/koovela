import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, type Envelope } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { runWithContext } from '@koovela/platform-tenant-context';
import { opsActionConsumer } from '../admin/actions-job.ts';
import { OPS_ACTION_EVENT } from '../admin/service.ts';
import { startMigrationEnv, type MigrationEnv } from '../migration-runs/__tests__/migration-env.ts';
import { runMigrations } from '../migration-runs/orchestrator.ts';
import { InjectedMigrationFailure } from '../migration-runs/tenant-result.ts';
import { readAuditOutbox } from '@koovela/platform-audit';
import { actorUuid } from '../audit.ts';
import { exportActions, publishProvisionalAudit } from '../ops-log.ts';
import { tenancyPlugin } from '../plugin.ts';

/**
 * T069 — ações da tela G03 contra MySQL real (REQ-TEN-050..052; data-model.md `ops_action_log`):
 * justificativa obrigatória; registro com ator, ação, alvo, justificativa, IP, request_id e
 * horário; a mesma Idempotency-Key não gera segunda execução nem segunda linha; ação recusada não
 * deixa linha; sem operador (o gateway não validou o Cloudflare Access) → 403.
 */
const TOKEN = 's'.repeat(40);
const OPERATOR = '7b1e5a9c-3d2f-4e8a-9b6c-1f0e2d3c4b5a';
const auth = { authorization: `Bearer ${TOKEN}`, 'x-koovela-operator': OPERATOR, 'x-koovela-client-ip': '203.0.113.7' };
let env: MigrationEnv;
let app: FastifyInstance;
let ids: string[];

beforeAll(async () => {
  env = await startMigrationEnv();
  ids = await env.seed(3);
  app = Fastify({ genReqId: () => newId() });
  app.addHook('onRequest', (_req, _reply, done) => runWithContext({ request_id: newId(), correlation_id: newId() }, done));
  await app.register(tenancyPlugin, { db: env.db, serviceToken: TOKEN, allowFaultInjection: false, gauges: false, environment: 'test' });
});
afterAll(async () => {
  await app?.close();
  await env?.stop();
});

const act = (key: string | undefined, payload: object, headers: Record<string, string> = auth) =>
  app.inject({ method: 'POST', url: '/v1/admin/tenancy/actions', headers: { ...headers, ...(key ? { 'idempotency-key': key } : {}) }, payload });
// Spec 004 (T018): a ação vai para a trilha de auditoria pelo `tenancy_outbox`, não mais para o `tenancy_ops_action_log`.
const logRows = () => readAuditOutbox(env.db, 'tenancy');
const transitions = async (tenantId: string) => (await env.db.selectFrom('tenancy_tenant_state_transition').select('transition_id').where('tenant_id', '=', uuidToBin(tenantId)).execute()).length;

describe('ações da tela G03', () => {
  it('sem justificativa (ou curta) é recusada e não registra nada', async () => {
    expect((await act('k0', { action: 'suspend', tenant_id: ids[0] })).statusCode).toBe(400);
    expect((await act('k0', { action: 'suspend', tenant_id: ids[0], justification: 'curta' })).statusCode).toBe(400);
    expect((await act('k0', { action: 'suspend', tenant_id: ids[0], justification: 'pedido de ana@cliente.com.br' })).json()).toMatchObject({ code: 'tenancy.justification_pii' });
    expect(await logRows()).toEqual([]);
    expect((await env.stateOf(ids[0] as string)).state).toBe('active');
  });

  it('ação aceita fica registrada com ator, ação, alvo, justificativa, IP, request_id e horário', async () => {
    const before = await transitions(ids[0] as string);
    const res = await act('k1', { action: 'suspend', tenant_id: ids[0], justification: 'pedido do cliente por telefone' });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ status: 'accepted' });
    const [row] = await logRows();
    expect(row).toMatchObject({ action: 'ops.tenancy.action', category: 'management', result: 'allowed', actor: { id: actorUuid(OPERATOR), profile: 'sre' }, justification: 'pedido do cliente por telefone', ip: '203.0.113.7', idempotency_key: `${OPERATOR}:k1`, details: { operation: 'suspend' }, source_domain: 'tenancy' });
    expect(row?.audit_id).toBe(res.json().action_id);
    expect(row?.target).toEqual({ type: 'tenant', id: ids[0] });
    expect(row?.tenant_id).toBe(ids[0]);
    expect(row?.request_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(row?.correlation_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Date.now() - new Date(row?.occurred_at as string).getTime()).toBeLessThan(60_000);
    expect(await env.stateOf(ids[0] as string)).toEqual({ state: 'suspended', state_reason: 'manual' });
    expect(await transitions(ids[0] as string)).toBe(before + 1);
  });

  it('a mesma Idempotency-Key não gera segunda execução nem segunda linha', async () => {
    const first = (await logRows())[0];
    const t = await transitions(ids[0] as string);
    const again = await act('k1', { action: 'suspend', tenant_id: ids[0], justification: 'pedido do cliente por telefone' });
    expect(again.statusCode).toBe(202);
    expect(again.json()).toEqual({ action_id: first?.audit_id, status: 'duplicate' });
    expect(await logRows()).toHaveLength(1);
    expect(await transitions(ids[0] as string)).toBe(t);
  });

  it('ação recusada pelo domínio não deixa linha, e a chave continua livre', async () => {
    const res = await act('k2', { action: 'archive', tenant_id: ids[1], justification: 'encerramento do contrato' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'tenancy.transition_not_allowed' });
    expect(await logRows()).toHaveLength(1);
    const ok = await act('k2', { action: 'reactivate', tenant_id: ids[0], justification: 'cliente regularizado' });
    expect(ok.json()).toMatchObject({ status: 'accepted' });
    expect((await env.stateOf(ids[0] as string)).state).toBe('active');
  });

  it('reprocessar pela tela: registra, publica para o workers e migra só o pendente', async () => {
    const failing = ids[2] as string;
    const run = await runMigrations(env.deps({ fault: (id) => void (id === failing && (() => { throw new InjectedMigrationFailure(); })()) }));
    expect(run.status).toBe('completed_with_failures');

    const failures = await app.inject({ method: 'GET', url: `/v1/admin/tenancy/migration-runs/${run.run_id}/failures`, headers: auth });
    expect(failures.json().items).toEqual([{ tenant_id: failing, domain: 'catalog', version: 2, error_code: 'migration_injected_failure', error_detail: 'migration=catalog/0002_note; phase=expand' }]);
    const pending = await app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants?state=migration_pending', headers: auth });
    expect(pending.json().items.map((t: { tenant_id: string; pending_failures: number }) => [t.tenant_id, t.pending_failures])).toEqual([[failing, 1]]);

    const res = await act('k3', { action: 'reprocess', run_id: run.run_id, justification: 'causa corrigida, reprocessar' });
    expect(res.json()).toMatchObject({ status: 'accepted' });
    const row = (await logRows()).at(-1);
    expect(row?.target).toEqual({ type: 'migration_run', id: run.run_id });
    const out = await env.db.selectFrom('tenancy_outbox').select('payload').where('event_type', '=', OPS_ACTION_EVENT).executeTakeFirstOrThrow();
    const envelope = (typeof out.payload === 'string' ? JSON.parse(out.payload) : out.payload) as Envelope;
    expect(envelope.data).toEqual({ action_id: res.json().action_id, action: 'reprocess', run_id: run.run_id, operator: OPERATOR });

    // O workers consome e roda o orquestrador.
    const job = opsActionConsumer({ deps: async () => env.deps({ actor: { type: 'sre', id: OPERATOR } }) });
    expect(await job.handle(env.db, envelope)).toMatch(/^reprocess:[0-9a-f-]{36}:completed$/);
    expect(await env.stateOf(failing)).toEqual({ state: 'active', state_reason: null });

    const runs = await app.inject({ method: 'GET', url: '/v1/admin/tenancy/migration-runs', headers: auth });
    expect(runs.json().items.map((r: { kind: string; status: string }) => `${r.kind}:${r.status}`)).toEqual(['reprocess:completed', 'apply:completed_with_failures']);
  });

  it('rollback pedido de uma execução que não é a última: o workers conclui com a recusa', async () => {
    const first = (await app.inject({ method: 'GET', url: '/v1/admin/tenancy/migration-runs', headers: auth })).json().items.at(-1).run_id as string;
    await runMigrations(env.deps());
    const job = opsActionConsumer({ deps: async () => env.deps() });
    const e = { data: { action: 'rollback', run_id: first, operator: OPERATOR } } as unknown as Envelope;
    expect(await job.handle(env.db, e)).toBe('refused:tenancy.migration_rollback_not_latest');
  });

  it('lista com filtro de versão e paginação por cursor', async () => {
    const all = await app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants?limit=2', headers: auth });
    expect(all.json().items).toHaveLength(2);
    expect(all.json().next_cursor).toMatch(/^[0-9a-f]{32}$/);
    const rest = await app.inject({ method: 'GET', url: `/v1/admin/tenancy/tenants?limit=2&cursor=${all.json().next_cursor}`, headers: auth });
    expect([...all.json().items, ...rest.json().items].map((t: { tenant_id: string }) => t.tenant_id)).toEqual(ids);
    expect(rest.json().next_cursor).toBeNull();
    expect((await app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants?domain=catalog&version_below=2', headers: auth })).json().items).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/v1/admin/tenancy/tenants?domain=catalog&version_below=3', headers: auth })).json().items).toHaveLength(3);
  });

  it('sem operador do Cloudflare Access → 403, sem registro', async () => {
    const n = (await logRows()).length;
    const res = await act('k9', { action: 'suspend', tenant_id: ids[1], justification: 'pedido do cliente' }, { authorization: `Bearer ${TOKEN}` });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'tenancy.operator_required' });
    expect(await logRows()).toHaveLength(n);
  });

  it('registros provisórios (anteriores à 004) exportados no formato audit-record.v1, na ordem original, e publicados sem duplicar (T019)', async () => {
    const schema = JSON.parse(readFileSync(fileURLToPath(new URL('../../../../specs/004-auditoria-flags/contracts/audit-record.schema.json', import.meta.url)), 'utf8'));
    const ajv = new Ajv2020({ strict: false });
    addFormats.default(ajv);
    const validate = ajv.compile(schema);
    // Linhas como as da 002, gravadas antes da trilha existir.
    const legacy = [
      { action: 'suspend' as const, at: new Date('2026-11-01T10:00:00Z'), tenant: ids[1], run: null },
      { action: 'reactivate' as const, at: new Date('2026-11-01T11:00:00Z'), tenant: ids[1], run: null },
      { action: 'reprocess' as const, at: new Date('2026-11-01T12:00:00Z'), tenant: null, run: newId() },
    ];
    for (const l of legacy) {
      await env.db
        .insertInto('tenancy_ops_action_log')
        .values({ action_id: uuidToBin(newId()), actor_id: OPERATOR, action: l.action, target_tenant_id: l.tenant ? uuidToBin(l.tenant) : null, target_run_id: l.run ? uuidToBin(l.run) : null, justification: 'registro anterior à trilha', ip: '203.0.113.7', request_id: newId(), correlation_id: uuidToBin(newId()), idempotency_key: null, occurred_at: l.at })
        .execute();
    }
    const records = await exportActions(env.db);
    expect(records.map((r) => r.action)).toEqual(['tenancy.suspend', 'tenancy.reactivate', 'tenancy.reprocess']);
    for (const r of records) expect(validate(r), JSON.stringify(validate.errors)).toBe(true);
    expect(records[2]?.target).toEqual({ type: 'migration_run', id: expect.any(String) });
    const before = (await logRows()).length;
    expect(await publishProvisionalAudit(env.db)).toEqual({ exported: 3 });
    expect(await publishProvisionalAudit(env.db)).toEqual({ exported: 3 });
    const published = (await logRows()).slice(before);
    expect(published.map((r) => r.audit_id)).toEqual(records.map((r) => r.audit_id));
  });
});
