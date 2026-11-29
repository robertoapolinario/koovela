import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readAuditOutbox } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { auditEnvelope } from '../__tests__/audit-fixtures.ts';
import { startBackoffice, type BackofficeEnv } from '../__tests__/backoffice-env.ts';
import { openBackofficeCrypto } from '../crypto.ts';
import { grantDpoAccess } from './dpo.ts';
import { ingestRecord } from './ingest.ts';
import { searchAudit, type SearchDeps, type Viewer, type ViewerProfile } from './search.ts';

// T042 — recorte por perfil, IP truncado fora do SRE, tenant só no próprio tenant, toda consulta vira
// registro `audit_access`, DPO só com concessão vigente (REQ-AUD-015/023/024/026/027).
let env: BackofficeEnv;
let deps: SearchDeps;
const A = '0190f0a1-0000-7000-8000-00000000000a';
const B = '0190f0a1-0000-7000-8000-00000000000b';
const SUPPORT = newId();
const OTHER_SUPPORT = newId();
const SESSION = newId();
const GROWTH = newId();
const SRE = newId();
const now = new Date('2026-11-20T12:00:00Z');
const at = (h: number) => new Date(`2026-11-20T${String(h).padStart(2, '0')}:00:00Z`);
const viewer = (accountId: string, profile: ViewerProfile, tenantId?: string): Viewer => ({ accountId, profile, ...(tenantId ? { tenantId } : {}), ip: '203.0.113.50', requestId: newId(), correlationId: newId() });
const window = { from: '2026-11-20T00:00:00Z', to: '2026-11-21T00:00:00Z' };

beforeAll(async () => {
  env = await startBackoffice();
  const crypto = await openBackofficeCrypto(env.db, randomBytes(32));
  deps = { db: env.db, crypto: async () => crypto, maxSyncDays: 90, now: () => now };
  const put = (o: Parameters<typeof auditEnvelope>[1], h: number) => ingestRecord(env.db, auditEnvelope('identity', { ...o, occurredAt: at(h) }), at(h));
  await put({ category: 'financial', action: 'payment.refund', actor: { id: newId(), profile: 'finance_ops' }, tenantId: A, ip: '198.51.100.23' }, 1);
  await put({ category: 'tenant_admin', action: 'team.invite', actor: { id: newId(), profile: 'owner' }, tenantId: A }, 2);
  await put({ category: 'support', action: 'support_session.open', actor: { id: SUPPORT, profile: 'support' }, tenantId: A, supportSessionId: SESSION }, 3);
  await put({ category: 'support', action: 'schedule.own.view', actor: { id: OTHER_SUPPORT, profile: 'support' }, tenantId: A, supportSessionId: SESSION }, 4);
  await put({ category: 'tenant_admin', action: 'team.remove', actor: { id: newId(), profile: 'owner' }, tenantId: B }, 5);
  await put({ category: 'management', action: 'platform_admin.create', actor: { id: GROWTH, profile: 'growth' }, tenantId: null }, 6);
}, 180_000);
afterAll(async () => env?.stop());

const actions = async (v: Viewer) => {
  const out = await searchAudit(deps, v, window);
  if (out.kind !== 'page') throw new Error('esperava página');
  return out.page.items.map((i) => i.action).sort();
};

describe('recorte da trilha por perfil', () => {
  it('SRE vê tudo, com IP completo', async () => {
    expect(await actions(viewer(SRE, 'sre'))).toHaveLength(6);
    const out = await searchAudit(deps, viewer(SRE, 'sre'), { ...window, action: 'payment.refund' });
    expect(out.kind === 'page' && out.page.items[0]?.ip).toBe('198.51.100.23');
  });

  it('Fin/Ops só as categorias financeiras, com IP truncado', async () => {
    expect(await actions(viewer(newId(), 'finance_ops'))).toEqual(['payment.refund']);
    const out = await searchAudit(deps, viewer(newId(), 'finance_ops'), window);
    expect(out.kind === 'page' && out.page.items[0]?.ip).toBe('198.51.100.0');
  });

  it('Suporte: os próprios e os das sessões em que esteve; Growth: só os próprios', async () => {
    expect(await actions(viewer(SUPPORT, 'support'))).toEqual(['schedule.own.view', 'support_session.open']);
    expect(await actions(viewer(GROWTH, 'growth'))).toEqual(['platform_admin.create']);
  });

  it('Proprietário: só o próprio tenant (equipe e sessões de suporte)', async () => {
    expect(await actions(viewer(newId(), 'owner', A))).toEqual(['payment.refund', 'schedule.own.view', 'support_session.open', 'team.invite']);
    expect(await actions(viewer(newId(), 'owner', B))).toEqual(['team.remove']);
    const support = await searchAudit(deps, viewer(newId(), 'owner', A), { ...window, support_only: true });
    expect(support.kind === 'page' && support.page.items.map((i) => i.action).sort()).toEqual(['schedule.own.view', 'support_session.open']);
  });

  it('toda consulta gera registro audit_access', async () => {
    const before = (await readAuditOutbox(env.db, 'backoffice')).filter((r) => r.category === 'audit_access').length;
    const v = viewer(SRE, 'sre');
    await searchAudit(deps, v, { ...window, tenant_id: A });
    const after = (await readAuditOutbox(env.db, 'backoffice')).filter((r) => r.category === 'audit_access');
    expect(after.length).toBe(before + 1);
    expect(after.at(-1)).toMatchObject({ action: 'audit.search', actor: { id: SRE, profile: 'sre' }, details: { filters: { tenant_id: A } } });
  });

  it('DPO: com concessão vigente vê como o SRE; vencida, volta ao próprio recorte', async () => {
    const dpo = newId();
    expect(await actions(viewer(dpo, 'growth'))).toEqual([]);
    await grantDpoAccess(env.db, viewer(SRE, 'sre'), { accountId: dpo, hours: 2, justification: 'Pedido do titular 123: levantar acessos' }, now);
    expect(await actions(viewer(dpo, 'growth'))).toHaveLength(6);
    const later = { ...deps, now: () => new Date(now.getTime() + 3 * 3_600_000) };
    const out = await searchAudit(later, viewer(dpo, 'growth'), window);
    expect(out.kind === 'page' && out.page.items).toEqual([]);
    expect((await readAuditOutbox(env.db, 'backoffice')).some((r) => r.action === 'audit.dpo_temporary_access' && r.target?.id === dpo)).toBe(true);
  });

  it('acima de 90 dias vira consulta assíncrona', async () => {
    const out = await searchAudit(deps, viewer(SRE, 'sre'), { from: '2026-01-01T00:00:00Z', to: '2026-11-21T00:00:00Z' });
    expect(out.kind).toBe('async');
  });
});
