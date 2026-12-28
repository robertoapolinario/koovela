// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("care_alert.write (self)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("care_alert.write", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (allow_scoped) — dentro do escopo", () => {
    expect(decide("care_alert.write", {"role":"professional","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("professional (allow_scoped) — fora do escopo", () => {
    expect(decide("care_alert.write", {"role":"professional","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("receptionist (deny) — negado", () => {
    expect(decide("care_alert.write", {"role":"receptionist","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("manager (deny) — negado", () => {
    expect(decide("care_alert.write", {"role":"manager","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("owner (allow) — permitido", () => {
    expect(decide("care_alert.write", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (deny) — negado", () => {
    expect(decide("care_alert.write", {"role":"support","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (absent) — negado", () => {
    expect(decide("care_alert.write", {"role":"finance_ops","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("growth (absent) — negado", () => {
    expect(decide("care_alert.write", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (deny) — negado", () => {
    expect(decide("care_alert.write", {"role":"sre","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("care_alert.write", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
