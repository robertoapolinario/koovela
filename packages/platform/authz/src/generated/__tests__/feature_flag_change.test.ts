// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("feature_flag.change (platform)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("feature_flag.change", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (absent) — negado", () => {
    expect(decide("feature_flag.change", {"role":"professional","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("receptionist (absent) — negado", () => {
    expect(decide("feature_flag.change", {"role":"receptionist","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("manager (absent) — negado", () => {
    expect(decide("feature_flag.change", {"role":"manager","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("owner (absent) — negado", () => {
    expect(decide("feature_flag.change", {"role":"owner","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("support (absent) — negado", () => {
    expect(decide("feature_flag.change", {"role":"support","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (absent) — negado", () => {
    expect(decide("feature_flag.change", {"role":"finance_ops","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("growth (absent) — negado", () => {
    expect(decide("feature_flag.change", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (allow) — permitido", () => {
    expect(decide("feature_flag.change", {"role":"sre","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("feature_flag.change", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
