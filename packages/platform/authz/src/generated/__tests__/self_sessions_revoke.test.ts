// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("self.sessions.revoke (self)", () => {
  it("consumer (allow_scoped) — dentro do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"consumer","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("consumer (allow_scoped) — fora do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"consumer","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("professional (allow_scoped) — dentro do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"professional","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("professional (allow_scoped) — fora do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"professional","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("receptionist (allow_scoped) — dentro do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"receptionist","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("receptionist (allow_scoped) — fora do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"receptionist","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("manager (allow_scoped) — dentro do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("manager (allow_scoped) — fora do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"manager","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("owner (allow_scoped) — dentro do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("owner (allow_scoped) — fora do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"owner","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("support (allow_scoped) — dentro do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"support","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (allow_scoped) — fora do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"support","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("finance_ops (allow_scoped) — dentro do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"finance_ops","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("finance_ops (allow_scoped) — fora do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"finance_ops","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("growth (allow_scoped) — dentro do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"growth","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("growth (allow_scoped) — fora do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"growth","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("sre (allow_scoped) — dentro do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"sre","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("sre (allow_scoped) — fora do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"sre","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("staff_no_tenant (allow_scoped) — dentro do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"staff_no_tenant","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("staff_no_tenant (allow_scoped) — fora do escopo", () => {
    expect(decide("self.sessions.revoke", {"role":"staff_no_tenant","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
});
