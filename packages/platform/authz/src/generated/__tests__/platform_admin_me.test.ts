// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("platform_admin.me (self)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("platform_admin.me", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (absent) — negado", () => {
    expect(decide("platform_admin.me", {"role":"professional","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("receptionist (absent) — negado", () => {
    expect(decide("platform_admin.me", {"role":"receptionist","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("manager (absent) — negado", () => {
    expect(decide("platform_admin.me", {"role":"manager","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("owner (absent) — negado", () => {
    expect(decide("platform_admin.me", {"role":"owner","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("support (allow_scoped) — dentro do escopo", () => {
    expect(decide("platform_admin.me", {"role":"support","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (allow_scoped) — fora do escopo", () => {
    expect(decide("platform_admin.me", {"role":"support","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("finance_ops (allow_scoped) — dentro do escopo", () => {
    expect(decide("platform_admin.me", {"role":"finance_ops","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("finance_ops (allow_scoped) — fora do escopo", () => {
    expect(decide("platform_admin.me", {"role":"finance_ops","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("growth (allow_scoped) — dentro do escopo", () => {
    expect(decide("platform_admin.me", {"role":"growth","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("growth (allow_scoped) — fora do escopo", () => {
    expect(decide("platform_admin.me", {"role":"growth","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("sre (allow_scoped) — dentro do escopo", () => {
    expect(decide("platform_admin.me", {"role":"sre","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("sre (allow_scoped) — fora do escopo", () => {
    expect(decide("platform_admin.me", {"role":"sre","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("platform_admin.me", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
