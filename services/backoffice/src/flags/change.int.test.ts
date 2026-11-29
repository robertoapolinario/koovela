import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readAuditOutbox } from '@koovela/platform-audit';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import type { FlagSnapshot } from '@koovela/platform-flags';
import { startBackoffice, type BackofficeEnv } from '../__tests__/backoffice-env.ts';
import type { Viewer } from '../audit/search.ts';
import { changeFlag, revertFlag } from './change.ts';
import { syncDefinitions } from './sync.ts';
import { projectTenant } from './tenants.ts';

// T051 — só SRE; justificativa; dry_run com afetados; If-Match antigo → 409; reversão com reverted_from;
// registro na trilha com antes e depois (REQ-FLG-007..010, SC-006).
let env: BackofficeEnv;
const written: FlagSnapshot[] = [];
const snapshots = { write: async (s: FlagSnapshot) => void written.push(s) };
const deps = () => ({ db: env.db, snapshots, koovelaEnv: 'production' });
const sre = (): Viewer => ({ accountId: newId(), profile: 'sre', ip: '203.0.113.9', requestId: newId(), correlationId: newId() });
const KEY = 'platform.example_banner';
const tenants = Array.from({ length: 10 }, () => newId());

beforeAll(async () => {
  env = await startBackoffice();
  await syncDefinitions(env.db, snapshots, 'production');
  for (const t of tenants) await projectTenant(env.db, createEnvelope({ event_type: 'tenancy.tenant.provisioned.v1', data: { state: 'active' }, correlation_id: newId(), actor: { type: 'system', id: 'tenancy' }, tenant_id: t }));
}, 180_000);
afterAll(async () => env?.stop());

const version = async () => Number((await env.db.selectFrom('backoffice_feature_flag').select('version').where('flag_key', '=', KEY).executeTakeFirstOrThrow()).version);

describe('mudança de flag', () => {
  it('perfil que não é SRE → 403; sem justificativa → recusado', async () => {
    const v = await version();
    await expect(changeFlag(deps(), { ...sre(), profile: 'support' }, { flagKey: KEY, ifMatch: v, environment: 'production', config: { default: true }, justification: 'ligar para todos' })).rejects.toMatchObject({ status: 403 });
    await expect(changeFlag(deps(), sre(), { flagKey: KEY, ifMatch: v, environment: 'production', config: { default: true }, justification: 'curta' })).rejects.toMatchObject({ code: 'flags.justification_required' });
  });

  it('dry_run mostra quantos tenants serão afetados, sem gravar', async () => {
    const v = await version();
    const r = await changeFlag(deps(), sre(), { flagKey: KEY, ifMatch: v, environment: 'production', config: { default: false, include: tenants.slice(0, 3) }, justification: 'piloto com três tenants', dryRun: true });
    expect(r).toEqual({ flag_key: KEY, version: v, affected_tenants: 3, dry_run: true });
    expect(await version()).toBe(v);
  });

  it('três mudanças, If-Match antigo → 409, histórico e reversão num passo', async () => {
    const v0 = await version();
    const a = await changeFlag(deps(), sre(), { flagKey: KEY, ifMatch: v0, environment: 'production', config: { default: false, include: [tenants[0] as string] }, justification: 'piloto com um tenant' });
    const b = await changeFlag(deps(), sre(), { flagKey: KEY, ifMatch: a.version, environment: 'production', config: { default: false, percentage: 5000 }, justification: 'metade dos tenants' });
    await expect(changeFlag(deps(), sre(), { flagKey: KEY, ifMatch: a.version, environment: 'production', config: { default: true }, justification: 'versão antiga na tela' })).rejects.toMatchObject({ code: 'flags.version_conflict', status: 409 });
    const c = await changeFlag(deps(), sre(), { flagKey: KEY, ifMatch: b.version, environment: 'production', config: { default: true }, justification: 'liberado para todos' });
    expect(c.affected_tenants).toBe(10);
    const r = await revertFlag(deps(), sre(), { flagKey: KEY, ifMatch: c.version, toVersion: a.version, justification: 'voltar ao piloto: erro em produção' });
    expect(r.version).toBe(c.version + 1);
    const row = await env.db.selectFrom('backoffice_feature_flag_version').select(['reverted_from', 'config']).where('flag_key', '=', KEY).where('version', '=', r.version).executeTakeFirstOrThrow();
    expect(row.reverted_from).toBe(a.version);
    expect(written.at(-1)?.flags[KEY]?.config).toMatchObject({ default: false, include: [tenants[0]] });
  });

  it('cada mudança vai à trilha com antes e depois, e vira evento', async () => {
    const audit = (await readAuditOutbox(env.db, 'backoffice')).filter((x) => x.action === 'feature_flag.change');
    expect(audit.length).toBeGreaterThanOrEqual(4);
    expect(audit.at(-1)).toMatchObject({ category: 'management', target: { type: 'feature_flag', id: KEY }, details: { reverted_from: expect.any(Number), before: { default: true }, after: { default: false } } });
    const events = await env.db.selectFrom('backoffice_outbox').select('event_type').where('event_type', 'like', 'backoffice.feature_flag.%').execute();
    expect(events.map((e) => e.event_type)).toEqual(expect.arrayContaining(['backoffice.feature_flag.changed.v1', 'backoffice.feature_flag.reverted.v1']));
  });

  it('desligar o interruptor gera kill_switch_triggered', async () => {
    const v = Number((await env.db.selectFrom('backoffice_feature_flag').select('version').where('flag_key', '=', 'payments.checkout_kill').executeTakeFirstOrThrow()).version);
    await changeFlag(deps(), sre(), { flagKey: 'payments.checkout_kill', ifMatch: v, environment: 'production', config: { default: true, kill_switch_off: true }, justification: 'checkout com erro de cobrança' });
    expect(await env.db.selectFrom('backoffice_outbox').select('event_type').where('event_type', '=', 'backoffice.feature_flag.kill_switch_triggered.v1').execute()).toHaveLength(1);
  });
});
