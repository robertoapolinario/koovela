// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("workforce.commission.rule.update (branch)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("workforce.commission.rule.update", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (absent) — negado", () => {
    expect(decide("workforce.commission.rule.update", {"role":"professional","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("receptionist (absent) — negado", () => {
    expect(decide("workforce.commission.rule.update", {"role":"receptionist","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("manager (allow_scoped) — dentro do escopo", () => {
    expect(decide("workforce.commission.rule.update", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("manager (allow_scoped) — fora do escopo", () => {
    expect(decide("workforce.commission.rule.update", {"role":"manager","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("owner (allow) — permitido", () => {
    expect(decide("workforce.commission.rule.update", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (absent) — negado", () => {
    expect(decide("workforce.commission.rule.update", {"role":"support","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (absent) — negado", () => {
    expect(decide("workforce.commission.rule.update", {"role":"finance_ops","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("growth (absent) — negado", () => {
    expect(decide("workforce.commission.rule.update", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (absent) — negado", () => {
    expect(decide("workforce.commission.rule.update", {"role":"sre","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("workforce.commission.rule.update", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
