// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("platform_admin.create (platform)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("platform_admin.create", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (absent) — negado", () => {
    expect(decide("platform_admin.create", {"role":"professional","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("receptionist (absent) — negado", () => {
    expect(decide("platform_admin.create", {"role":"receptionist","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("manager (absent) — negado", () => {
    expect(decide("platform_admin.create", {"role":"manager","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("owner (absent) — negado", () => {
    expect(decide("platform_admin.create", {"role":"owner","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("support (absent) — negado", () => {
    expect(decide("platform_admin.create", {"role":"support","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (absent) — negado", () => {
    expect(decide("platform_admin.create", {"role":"finance_ops","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("growth (absent) — negado", () => {
    expect(decide("platform_admin.create", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (allow) — permitido", () => {
    expect(decide("platform_admin.create", {"role":"sre","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("platform_admin.create", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
