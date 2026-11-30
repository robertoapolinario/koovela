import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startBusinessEnv, ownerOf, type BusinessEnv } from '../__tests__/business-env.ts';
import { createBusiness } from '../business/business.ts';
import { createBranch } from '../branches/branches.ts';
import { getOpeningHours, setOpeningHours } from './hours.ts';

// T054 — intervalos sem sobreposição (`data-model.md` `tenancy_opening_hours.start_local`,
// `tenancy_opening_hours.end_local`); exceção prevalece (`tenancy_hours_exception.kind`,
// `tenancy_hours_exception.confirmed`); fuso da filial; nada é cancelado (REQ-NEG-030..032, SC-008).
let env: BusinessEnv;
let tenant: string;
beforeAll(async () => {
  env = await startBusinessEnv();
  tenant = await env.provision();
}, 300_000);
afterAll(async () => env?.stop());

const deps = () => ({ platform: env.spaces.platform, tenant: env.spaces.tenant(tenant), crypto: env.crypto, geocoder: env.geocoder });

describe('horário de funcionamento', () => {
  it('semana com almoço, feriados sugeridos a confirmar, exceção e fuso de Manaus', async () => {
    const owner = ownerOf(tenant);
    const b = await createBusiness(deps(), owner, { name: 'Horário Norte', verticalCode: 'nails' });
    const br = await createBranch(deps(), owner, { businessId: b.business_id, name: 'Manaus', timezone: 'America/Manaus', address: { cep: '69005000', street: 'Av. Eduardo Ribeiro', number: '10', city: 'Manaus', state: 'AM' } });
    const suggested = await env.spaces.tenant(tenant).selectFrom('tenancy_hours_exception').select(['source', 'confirmed']).where('branch_id', '=', uuidToBin(br.branch_id)).execute();
    expect(suggested.length).toBeGreaterThan(0);
    expect(suggested.every((s) => s.source === 'suggested_holiday' && !Number(s.confirmed))).toBe(true);
    const weekly = [1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, intervals: [{ start: '09:00', end: '12:00' }, { start: '13:00', end: '19:00' }] }));
    const r = await setOpeningHours({ tenant: env.spaces.tenant(tenant) }, owner, br.branch_id, { timezone: 'America/Manaus', weekly, exceptions: [{ date: '2099-02-15', kind: 'special_hours', intervals: [{ start: '10:00', end: '14:00' }], source: 'manual' }] });
    expect(r).toEqual({ appointments_outside: null, version: 1 });
    const h = await getOpeningHours(env.spaces.tenant(tenant), owner, br.branch_id);
    expect(h.timezone).toBe('America/Manaus');
    expect(h.weekly[0]?.intervals).toEqual([{ start: '09:00', end: '12:00' }, { start: '13:00', end: '19:00' }]);
    expect(h.weekly[6]?.intervals).toEqual([]);
    expect(h.exceptions).toEqual([{ date: '2099-02-15', kind: 'special_hours', intervals: [{ start: '10:00', end: '14:00' }], source: 'manual', holiday_code: null, confirmed: true }]);
    const ev = await env.spaces.tenant(tenant).selectFrom('tenancy_outbox').select('event_type').where('event_type', '=', 'tenancy.branch.hours_changed.v1').execute();
    expect(ev).toHaveLength(1);
  });

  it('sobreposição e horário invertido são recusados; Gerente de outra filial recebe 404', async () => {
    const owner = ownerOf(tenant);
    const b = await createBusiness(deps(), owner, { name: 'Horário Erro', verticalCode: 'nails' });
    const br = await createBranch(deps(), owner, { businessId: b.business_id, name: 'X' });
    const set = (weekly: { weekday: number; intervals: { start: string; end: string }[] }[], c = owner) => setOpeningHours({ tenant: env.spaces.tenant(tenant) }, c, br.branch_id, { timezone: 'America/Sao_Paulo', weekly, exceptions: [] });
    await expect(set([{ weekday: 1, intervals: [{ start: '09:00', end: '13:00' }, { start: '12:00', end: '18:00' }] }])).rejects.toMatchObject({ code: 'tenancy.hours_overlap' });
    await expect(set([{ weekday: 1, intervals: [{ start: '18:00', end: '09:00' }] }])).rejects.toMatchObject({ code: 'tenancy.hours_invalid' });
    await expect(set([], ownerOf(tenant, { roles: ['manager'], branchScope: [] }))).rejects.toMatchObject({ status: 404 });
  });
});
