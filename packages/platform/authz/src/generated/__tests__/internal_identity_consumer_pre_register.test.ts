// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("internal.identity.consumer.pre_register (internal)", () => {
  it("consumer (internal) — nenhum papel", () => {
    expect(decide("internal.identity.consumer.pre_register", {"role":"consumer","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("professional (internal) — nenhum papel", () => {
    expect(decide("internal.identity.consumer.pre_register", {"role":"professional","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("receptionist (internal) — nenhum papel", () => {
    expect(decide("internal.identity.consumer.pre_register", {"role":"receptionist","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("manager (internal) — nenhum papel", () => {
    expect(decide("internal.identity.consumer.pre_register", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("owner (internal) — nenhum papel", () => {
    expect(decide("internal.identity.consumer.pre_register", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("support (internal) — nenhum papel", () => {
    expect(decide("internal.identity.consumer.pre_register", {"role":"support","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (internal) — nenhum papel", () => {
    expect(decide("internal.identity.consumer.pre_register", {"role":"finance_ops","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("growth (internal) — nenhum papel", () => {
    expect(decide("internal.identity.consumer.pre_register", {"role":"growth","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("sre (internal) — nenhum papel", () => {
    expect(decide("internal.identity.consumer.pre_register", {"role":"sre","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (internal) — nenhum papel", () => {
    expect(decide("internal.identity.consumer.pre_register", {"role":"staff_no_tenant","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
});
