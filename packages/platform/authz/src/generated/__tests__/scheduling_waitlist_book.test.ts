// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("scheduling.waitlist.book (branch)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("scheduling.waitlist.book", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (absent) — negado", () => {
    expect(decide("scheduling.waitlist.book", {"role":"professional","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("receptionist (allow_scoped) — dentro do escopo", () => {
    expect(decide("scheduling.waitlist.book", {"role":"receptionist","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("receptionist (allow_scoped) — fora do escopo", () => {
    expect(decide("scheduling.waitlist.book", {"role":"receptionist","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("manager (allow_scoped) — dentro do escopo", () => {
    expect(decide("scheduling.waitlist.book", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("manager (allow_scoped) — fora do escopo", () => {
    expect(decide("scheduling.waitlist.book", {"role":"manager","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("owner (allow) — permitido", () => {
    expect(decide("scheduling.waitlist.book", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (allow_in_support_session) — em sessão de suporte", () => {
    expect(decide("scheduling.waitlist.book", {"role":"support","granted":false,"support":true,"inScope":true})).toBe('allow');
  });
  it("support (allow_in_support_session) — fora de sessão de suporte", () => {
    expect(decide("scheduling.waitlist.book", {"role":"support","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (absent) — negado", () => {
    expect(decide("scheduling.waitlist.book", {"role":"finance_ops","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("growth (absent) — negado", () => {
    expect(decide("scheduling.waitlist.book", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (absent) — negado", () => {
    expect(decide("scheduling.waitlist.book", {"role":"sre","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("scheduling.waitlist.book", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
