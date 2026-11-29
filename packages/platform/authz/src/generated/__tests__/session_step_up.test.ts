// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("session.step_up (self)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("session.step_up", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.step_up", {"role":"professional","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("professional (allow_scoped) — fora do escopo", () => {
    expect(decide("session.step_up", {"role":"professional","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("receptionist (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.step_up", {"role":"receptionist","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("receptionist (allow_scoped) — fora do escopo", () => {
    expect(decide("session.step_up", {"role":"receptionist","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("manager (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.step_up", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("manager (allow_scoped) — fora do escopo", () => {
    expect(decide("session.step_up", {"role":"manager","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("owner (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.step_up", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("owner (allow_scoped) — fora do escopo", () => {
    expect(decide("session.step_up", {"role":"owner","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("support (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.step_up", {"role":"support","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (allow_scoped) — fora do escopo", () => {
    expect(decide("session.step_up", {"role":"support","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("finance_ops (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.step_up", {"role":"finance_ops","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("finance_ops (allow_scoped) — fora do escopo", () => {
    expect(decide("session.step_up", {"role":"finance_ops","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("growth (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.step_up", {"role":"growth","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("growth (allow_scoped) — fora do escopo", () => {
    expect(decide("session.step_up", {"role":"growth","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("sre (allow_scoped) — dentro do escopo", () => {
    expect(decide("session.step_up", {"role":"sre","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("sre (allow_scoped) — fora do escopo", () => {
    expect(decide("session.step_up", {"role":"sre","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("session.step_up", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
