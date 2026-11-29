// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("session.switch_tenant (self)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("session.switch_tenant", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.switch_tenant", {"role":"professional","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("professional (allow_scoped) — fora do escopo", () => {
    expect(decide("session.switch_tenant", {"role":"professional","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("receptionist (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.switch_tenant", {"role":"receptionist","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("receptionist (allow_scoped) — fora do escopo", () => {
    expect(decide("session.switch_tenant", {"role":"receptionist","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("manager (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.switch_tenant", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("manager (allow_scoped) — fora do escopo", () => {
    expect(decide("session.switch_tenant", {"role":"manager","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("owner (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.switch_tenant", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("owner (allow_scoped) — fora do escopo", () => {
    expect(decide("session.switch_tenant", {"role":"owner","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("support (absent) — negado", () => {
    expect(decide("session.switch_tenant", {"role":"support","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (absent) — negado", () => {
    expect(decide("session.switch_tenant", {"role":"finance_ops","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("growth (absent) — negado", () => {
    expect(decide("session.switch_tenant", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (absent) — negado", () => {
    expect(decide("session.switch_tenant", {"role":"sre","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.switch_tenant", {"role":"staff_no_tenant","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("staff_no_tenant (allow_scoped) — fora do escopo", () => {
    expect(decide("session.switch_tenant", {"role":"staff_no_tenant","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
});
