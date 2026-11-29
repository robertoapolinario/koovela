// Gerado por `pnpm rbac:generate` de packages/contracts/rbac/permissions.yaml. Não edite.
import { describe, expect, it } from 'vitest';
import { decide } from '../../__tests__/cell-harness.ts';

describe("public.passkey.verify (public)", () => {
  it("consumer (public) — qualquer um", () => {
    expect(decide("public.passkey.verify", {"role":"consumer","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("professional (public) — qualquer um", () => {
    expect(decide("public.passkey.verify", {"role":"professional","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("receptionist (public) — qualquer um", () => {
    expect(decide("public.passkey.verify", {"role":"receptionist","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("manager (public) — qualquer um", () => {
    expect(decide("public.passkey.verify", {"role":"manager","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("owner (public) — qualquer um", () => {
    expect(decide("public.passkey.verify", {"role":"owner","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("support (public) — qualquer um", () => {
    expect(decide("public.passkey.verify", {"role":"support","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("finance_ops (public) — qualquer um", () => {
    expect(decide("public.passkey.verify", {"role":"finance_ops","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("growth (public) — qualquer um", () => {
    expect(decide("public.passkey.verify", {"role":"growth","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("sre (public) — qualquer um", () => {
    expect(decide("public.passkey.verify", {"role":"sre","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
  it("staff_no_tenant (public) — qualquer um", () => {
    expect(decide("public.passkey.verify", {"role":"staff_no_tenant","granted":false,"support":false,"inScope":true})).toBe('allow');
  });
});
