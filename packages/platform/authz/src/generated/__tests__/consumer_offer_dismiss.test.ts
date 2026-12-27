// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("consumer.offer.dismiss (self)", () => {
  it("consumer (allow_scoped) — dentro do escopo", () => {
    expect(decide("consumer.offer.dismiss", {"role":"consumer","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("consumer (allow_scoped) — fora do escopo", () => {
    expect(decide("consumer.offer.dismiss", {"role":"consumer","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("professional (absent) — negado", () => {
    expect(decide("consumer.offer.dismiss", {"role":"professional","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("receptionist (absent) — negado", () => {
    expect(decide("consumer.offer.dismiss", {"role":"receptionist","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("manager (absent) — negado", () => {
    expect(decide("consumer.offer.dismiss", {"role":"manager","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("owner (absent) — negado", () => {
    expect(decide("consumer.offer.dismiss", {"role":"owner","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("support (absent) — negado", () => {
    expect(decide("consumer.offer.dismiss", {"role":"support","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (absent) — negado", () => {
    expect(decide("consumer.offer.dismiss", {"role":"finance_ops","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("growth (absent) — negado", () => {
    expect(decide("consumer.offer.dismiss", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (absent) — negado", () => {
    expect(decide("consumer.offer.dismiss", {"role":"sre","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("consumer.offer.dismiss", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
