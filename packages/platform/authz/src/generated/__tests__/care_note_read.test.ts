// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("care_note.read (self)", () => {
  it("consumer (allow_scoped) — dentro do escopo", () => {
    expect(decide("care_note.read", {"role":"consumer","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("consumer (allow_scoped) — fora do escopo", () => {
    expect(decide("care_note.read", {"role":"consumer","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("professional (allow_scoped) — dentro do escopo", () => {
    expect(decide("care_note.read", {"role":"professional","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("professional (allow_scoped) — fora do escopo", () => {
    expect(decide("care_note.read", {"role":"professional","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("receptionist (deny) — negado", () => {
    expect(decide("care_note.read", {"role":"receptionist","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("manager (allow_if_granted:manager.care_note.read) — com a permissão concedida", () => {
    expect(decide("care_note.read", {"role":"manager","granted":true,"support":false,"inScope":true})).toBe('allow');
  });
  it("manager (allow_if_granted:manager.care_note.read) — sem a permissão concedida", () => {
    expect(decide("care_note.read", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("owner (allow) — permitido", () => {
    expect(decide("care_note.read", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (deny) — negado", () => {
    expect(decide("care_note.read", {"role":"support","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (absent) — negado", () => {
    expect(decide("care_note.read", {"role":"finance_ops","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("growth (absent) — negado", () => {
    expect(decide("care_note.read", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (deny) — negado", () => {
    expect(decide("care_note.read", {"role":"sre","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("care_note.read", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
