// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("consumer_record.read (branch)", () => {
  it("consumer (absent) — negado", () => {
    expect(decide("consumer_record.read", {"role":"consumer","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("professional (allow_scoped) — dentro do escopo", () => {
    expect(decide("consumer_record.read", {"role":"professional","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("professional (allow_scoped) — fora do escopo", () => {
    expect(decide("consumer_record.read", {"role":"professional","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("receptionist (allow_scoped) — dentro do escopo", () => {
    expect(decide("consumer_record.read", {"role":"receptionist","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("receptionist (allow_scoped) — fora do escopo", () => {
    expect(decide("consumer_record.read", {"role":"receptionist","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("manager (allow_scoped) — dentro do escopo", () => {
    expect(decide("consumer_record.read", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("manager (allow_scoped) — fora do escopo", () => {
    expect(decide("consumer_record.read", {"role":"manager","granted":false,"support":false,"inScope":false})).toBe('forbidden');
  });
  it("owner (allow) — permitido", () => {
    expect(decide("consumer_record.read", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (allow_in_support_session) — em sessão de suporte", () => {
    expect(decide("consumer_record.read", {"role":"support","granted":false,"support":true,"inScope":true})).toBe('allow');
  });
  it("support (allow_in_support_session) — fora de sessão de suporte", () => {
    expect(decide("consumer_record.read", {"role":"support","granted":false,"support":false,"inScope":true})).toBe('forbidden');
  });
  it("finance_ops (absent) — negado", () => {
    expect(decide("consumer_record.read", {"role":"finance_ops","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("growth (absent) — negado", () => {
    expect(decide("consumer_record.read", {"role":"growth","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("sre (absent) — negado", () => {
    expect(decide("consumer_record.read", {"role":"sre","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
  it("staff_no_tenant (absent) — negado", () => {
    expect(decide("consumer_record.read", {"role":"staff_no_tenant","granted":true,"support":true,"inScope":true})).toBe('forbidden');
  });
});
