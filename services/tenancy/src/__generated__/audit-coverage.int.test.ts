// Gerado por `pnpm audit:generate` (packages/platform/audit/src/generator). Não edite.
// Spec 004, T013 (REQ-AUD-001/006, SC-001): uma ação auditada com rota exige cenário e exatamente um registro por alvo.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditCoverage } from '../audit-coverage.scenarios.ts';

const ACTIONS = ["branch.change_state","business.publish","business.unpublish","internal.tenancy.provision","internal.tenancy.transition","ops.tenancy.action","slug.change_by_support","tenancy_setting.health_deposit_range.update","tenant.client_profile.update","tenant.terms.accept"] as const;
type Harness = Awaited<ReturnType<typeof auditCoverage.setup>>;
let h: Harness;
beforeAll(async () => {
  h = await auditCoverage.setup();
}, 180_000);
afterAll(async () => h?.stop());

describe('cobertura de auditoria (tenancy)', () => {
  it('toda ação auditada com rota tem cenário', () => {
    expect(ACTIONS.filter((a) => !(a in auditCoverage.scenarios))).toEqual([]);
  });

  it.each(ACTIONS)('%s gera exatamente um registro por alvo', async (action) => {
    const scenario = auditCoverage.scenarios[action];
    if (!scenario) throw new Error(`sem cenário para ${action}`);
    const before = (await h.auditRecords()).length;
    const result = await scenario(h);
    const fresh = (await h.auditRecords()).slice(before).filter((r) => r.action === action);
    expect(fresh).toHaveLength((result && result.targets) || 1);
    expect(new Set(fresh.map((r) => r.correlation_id)).size).toBe(1);
    for (const r of fresh) expect(r).toMatchObject({ action, result: 'allowed', source_domain: 'tenancy' });
  });
});
