// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("payments.payee.read (network)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("payments.payee.read", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (allow_scoped) — dentro do escopo", () => {
    expect(decide("payments.payee.read", {"role":"professional","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("professional (allow_scoped) — fora do escopo", () => {
    expect(decide("payments.payee.read", {"role":"professional","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("receptionist (absent) — negado", () => {
    expect(decide("payments.payee.read", {"role":"receptionist","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("manager (allow) — permitido", () => {
    expect(decide("payments.payee.read", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("owner (allow) — permitido", () => {
    expect(decide("payments.payee.read", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (absent) — negado", () => {
    expect(decide("payments.payee.read", {"role":"support","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (allow) — permitido", () => {
    expect(decide("payments.payee.read", {"role":"finance_ops","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("growth (absent) — negado", () => {
    expect(decide("payments.payee.read", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (absent) — negado", () => {
    expect(decide("payments.payee.read", {"role":"sre","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("payments.payee.read", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
