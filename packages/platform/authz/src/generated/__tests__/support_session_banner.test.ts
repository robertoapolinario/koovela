// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("support_session.banner (network)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("support_session.banner", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (allow) — permitido", () => {
    expect(decide("support_session.banner", {"role":"professional","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("receptionist (allow) — permitido", () => {
    expect(decide("support_session.banner", {"role":"receptionist","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("manager (allow) — permitido", () => {
    expect(decide("support_session.banner", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("owner (allow) — permitido", () => {
    expect(decide("support_session.banner", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (absent) — negado", () => {
    expect(decide("support_session.banner", {"role":"support","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (absent) — negado", () => {
    expect(decide("support_session.banner", {"role":"finance_ops","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("growth (absent) — negado", () => {
    expect(decide("support_session.banner", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (absent) — negado", () => {
    expect(decide("support_session.banner", {"role":"sre","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("support_session.banner", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
