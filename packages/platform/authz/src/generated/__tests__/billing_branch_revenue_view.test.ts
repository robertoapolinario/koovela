// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("billing.branch_revenue.view (branch)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("billing.branch_revenue.view", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (absent) — negado", () => {
    expect(decide("billing.branch_revenue.view", {"role":"professional","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("receptionist (absent) — negado", () => {
    expect(decide("billing.branch_revenue.view", {"role":"receptionist","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("manager (allow_if_granted:manager.billing.view) — com a permissão concedida", () => {
    expect(decide("billing.branch_revenue.view", {"role":"manager","granted":true,"support":false,"inScope":true})).toBe('allow');
  });
  it("manager (allow_if_granted:manager.billing.view) — sem a permissão concedida", () => {
    expect(decide("billing.branch_revenue.view", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("owner (allow) — permitido", () => {
    expect(decide("billing.branch_revenue.view", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (absent) — negado", () => {
    expect(decide("billing.branch_revenue.view", {"role":"support","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (allow) — permitido", () => {
    expect(decide("billing.branch_revenue.view", {"role":"finance_ops","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("growth (absent) — negado", () => {
    expect(decide("billing.branch_revenue.view", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (absent) — negado", () => {
    expect(decide("billing.branch_revenue.view", {"role":"sre","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("billing.branch_revenue.view", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
