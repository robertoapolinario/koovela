// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("public.cep.lookup (public)", () => {
  it("consumer (public) — qualquer um", () => {
    expect(decide("public.cep.lookup", {"role":"consumer","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("professional (public) — qualquer um", () => {
    expect(decide("public.cep.lookup", {"role":"professional","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("receptionist (public) — qualquer um", () => {
    expect(decide("public.cep.lookup", {"role":"receptionist","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("manager (public) — qualquer um", () => {
    expect(decide("public.cep.lookup", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("owner (public) — qualquer um", () => {
    expect(decide("public.cep.lookup", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (public) — qualquer um", () => {
    expect(decide("public.cep.lookup", {"role":"support","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("finance_ops (public) — qualquer um", () => {
    expect(decide("public.cep.lookup", {"role":"finance_ops","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("growth (public) — qualquer um", () => {
    expect(decide("public.cep.lookup", {"role":"growth","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("sre (public) — qualquer um", () => {
    expect(decide("public.cep.lookup", {"role":"sre","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("staff_no_tenant (public) — qualquer um", () => {
    expect(decide("public.cep.lookup", {"role":"staff_no_tenant","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
});
