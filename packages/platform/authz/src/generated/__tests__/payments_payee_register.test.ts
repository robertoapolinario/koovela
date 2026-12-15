// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("payments.payee.register (network)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("payments.payee.register", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (allow_scoped) — dentro do escopo", () => {
    expect(decide("payments.payee.register", {"role":"professional","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("professional (allow_scoped) — fora do escopo", () => {
    expect(decide("payments.payee.register", {"role":"professional","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("receptionist (absent) — negado", () => {
    expect(decide("payments.payee.register", {"role":"receptionist","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("manager (absent) — negado", () => {
    expect(decide("payments.payee.register", {"role":"manager","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("owner (allow) — permitido", () => {
    expect(decide("payments.payee.register", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (absent) — negado", () => {
    expect(decide("payments.payee.register", {"role":"support","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (absent) — negado", () => {
    expect(decide("payments.payee.register", {"role":"finance_ops","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("growth (absent) — negado", () => {
    expect(decide("payments.payee.register", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (absent) — negado", () => {
    expect(decide("payments.payee.register", {"role":"sre","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("payments.payee.register", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
