// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("loyalty.configure (branch)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("loyalty.configure", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (absent) — negado", () => {
    expect(decide("loyalty.configure", {"role":"professional","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("receptionist (absent) — negado", () => {
    expect(decide("loyalty.configure", {"role":"receptionist","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("manager (allow_if_granted:manager.loyalty.configure) — com a permissão concedida", () => {
    expect(decide("loyalty.configure", {"role":"manager","granted":true,"support":false,"inScope":true})).toBe('allow');
  });
  it("manager (allow_if_granted:manager.loyalty.configure) — sem a permissão concedida", () => {
    expect(decide("loyalty.configure", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("owner (allow) — permitido", () => {
    expect(decide("loyalty.configure", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (absent) — negado", () => {
    expect(decide("loyalty.configure", {"role":"support","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (absent) — negado", () => {
    expect(decide("loyalty.configure", {"role":"finance_ops","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("growth (absent) — negado", () => {
    expect(decide("loyalty.configure", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (absent) — negado", () => {
    expect(decide("loyalty.configure", {"role":"sre","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("loyalty.configure", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
