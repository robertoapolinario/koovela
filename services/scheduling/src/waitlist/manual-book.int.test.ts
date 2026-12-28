import { readAuditOutbox } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { ownerCaller, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { FREE_STARTS, NOW, openSchedule, seedWaitlist, startWaitlistEnv, type WaitlistSeed } from '../__tests__/waitlist-seed.ts';
import type { Caller } from '../context.ts';
import { testNoteCrypto } from '../crypto.ts';
import { joinWaitlist, waitlistEntryTenant } from './entry.ts';
import { getWaitlistSettings, setWaitlistSettings } from './settings.ts';
import { bookFromWaitlist, listBranchWaitlist } from './staff.ts';

/** T022 (spec 014, US3; REQ-FIL-020 e 021): horários livres com quem encaixa e agendamento pela equipe. */
let env: SchedulingEnv;
beforeAll(async () => {
  env = await startWaitlistEnv();
});
afterAll(async () => env?.stop());

const PEOPLE = new Map<string, { name: string; phone: string }>();
const [S1400, S1430] = FREE_STARTS;

async function shop() {
  const s = await seedWaitlist(env);
  await openSchedule(env, s);
  const ports = { ...env.ports, identity: { ...env.ports.identity!, getConsumerContact: async ({ consumerId }: { consumerId: string }) => PEOPLE.get(consumerId) ?? null } };
  const deps = { ...s.deps, ports, projections: env.spaces.projections, noteCrypto: testNoteCrypto(), getRedis: async () => null };
  let tick = 0;
  const join = async (name: string, over: Parameters<WaitlistSeed['join']>[0] = {}) => {
    const consumerId = newId();
    PEOPLE.set(consumerId, { name, phone: `+55119888801${String(PEOPLE.size).padStart(2, '0')}` });
    const now = new Date(NOW.getTime() + tick++ * 1000);
    return { consumerId, id: (await joinWaitlist({ ...s.deps, now: () => now }, s.join({ consumerId, ...over }))).entry_id };
  };
  const owner = ownerCaller(s.tenantId);
  const list = (caller: Caller = owner) => listBranchWaitlist(deps, caller, { branchId: s.branchId });
  const book = (entryId: string, startIso: string, caller: Caller = owner) => bookFromWaitlist(deps, caller, { entryId, startIso, professionalId: s.proId, correlationId: newId() });
  const row = (appointmentId: string) => s.deps.tenant.selectFrom('scheduling_appointment').selectAll().where('appointment_id', '=', uuidToBin(appointmentId)).executeTakeFirstOrThrow();
  const stateOf = async (id: string) => (await s.deps.tenant.selectFrom('scheduling_waitlist_entry').select('state').where('entry_id', '=', uuidToBin(id)).executeTakeFirstOrThrow()).state;
  return { s, deps, join, owner, list, book, row, stateOf };
}

it('mostra cada horário livre com quem encaixa, por ordem de chegada, com nome e celular (cenários 1 e 4)', async () => {
  const w = await shop();
  const any = await w.join('Ana Souza');
  const exact = await w.join('Bruna Torres', { dayWindow: { from: '14:30', to: '14:30' } });
  const later = await w.join('Rita Campos', { periodFrom: '2026-08-06', periodTo: '2026-08-08' });
  const out = await w.list();
  expect(out.waiting_count).toBe(3);
  expect(out.entries.map((e) => [e.entry_id, e.consumer_name, e.consumer_phone, e.item_name])).toEqual(
    [any, exact, later].map((e) => [e.id, PEOPLE.get(e.consumerId)!.name, PEOPLE.get(e.consumerId)!.phone, 'Corte']),
  );
  expect(out.openings).toEqual([
    { date: '2026-08-03', professional_id: w.s.proId, professional_name: 'Ana Souza', starts: [S1400], entry_ids: [any.id] },
    { date: '2026-08-03', professional_id: w.s.proId, professional_name: 'Ana Souza', starts: [S1430], entry_ids: [any.id, exact.id] },
  ]);
});

it('o encaixe cria agendamento manual com origem fila, encerra a entrada e tira o horário da lista (cenário 2)', async () => {
  const w = await shop();
  const [ana, bia] = [await w.join('Ana Souza'), await w.join('Bia Lopes')];
  const view = await w.book(ana.id, S1400);
  expect(await w.row(view.appointment_id)).toMatchObject({ state: 'CONFIRMADO', origin: 'waitlist', origin_ref: ana.id, channel: 'staff_panel' });
  expect(await w.stateOf(ana.id)).toBe('fulfilled');
  expect(await waitlistEntryTenant(w.s.deps.platform, ana.consumerId, ana.id)).toBeNull();
  const link = await w.s.deps.tenant.selectFrom('scheduling_client_link').select('display_name_cache').where('consumer_id', '=', uuidToBin(ana.consumerId)).executeTakeFirstOrThrow();
  expect(link.display_name_cache).toBe('Ana Souza');
  const events = (await w.s.deps.tenant.selectFrom('scheduling_outbox').selectAll().execute()).map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { event_type: string; data: unknown });
  expect(events.find((e) => e.event_type === 'scheduling.waitlist_entry.fulfilled.v1')?.data).toEqual({ entry_id: ana.id, consumer_id: ana.consumerId, branch_id: w.s.branchId, state: 'fulfilled' });
  // Quem continua na fila só vê o horário que sobrou: o do encaixe não pode mais ser oferecido.
  expect((await w.list()).openings).toMatchObject([{ starts: [S1430], entry_ids: [bia.id] }]);
});

it('dois encaixes simultâneos no mesmo horário: um só vence, e a outra pessoa continua na fila', async () => {
  const w = await shop();
  const people = [await w.join('Ana Souza'), await w.join('Bia Lopes')];
  const results = await Promise.allSettled(people.map((p) => w.book(p.id, S1400)));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect((await Promise.all(people.map((p) => w.stateOf(p.id)))).sort()).toEqual(['active', 'fulfilled']);
});

it('a mesma entrada não vira dois agendamentos', async () => {
  const w = await shop();
  const ana = await w.join('Ana Souza');
  const results = await Promise.allSettled([w.book(ana.id, S1400), w.book(ana.id, S1430)]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  await expect(w.book(ana.id, S1430)).rejects.toMatchObject({ status: 404 });
});

it('recepção de outra filial não vê nem encaixa', async () => {
  const w = await shop();
  const ana = await w.join('Ana Souza');
  const other: Caller = { ...w.owner, roles: ['receptionist'], branchScope: [newId()] };
  await expect(w.list(other)).rejects.toMatchObject({ status: 404 });
  await expect(w.book(ana.id, S1400, other)).rejects.toMatchObject({ status: 404 });
  expect(await w.stateOf(ana.id)).toBe('active');
});

it('oferta automática: ligada por padrão, muda com auditoria e só no próprio negócio (cenário 3)', async () => {
  const w = await shop();
  const deps = { tenant: w.s.deps.tenant, tenancy: env.ports.tenancy };
  const read = () => getWaitlistSettings(deps, w.s.tenantId, w.s.businessId);
  expect(await read()).toEqual({ business_id: w.s.businessId, auto_offer_enabled: true });
  await setWaitlistSettings(deps, w.owner, { business_id: w.s.businessId, auto_offer_enabled: false });
  expect((await read()).auto_offer_enabled).toBe(false);
  await setWaitlistSettings(deps, w.owner, { business_id: w.s.businessId, auto_offer_enabled: true });
  expect((await read()).auto_offer_enabled).toBe(true);
  const audits = (await readAuditOutbox(w.s.deps.tenant, 'scheduling')).filter((a) => a.action === 'scheduling.waitlist.settings');
  expect(audits).toHaveLength(2);
  await expect(setWaitlistSettings(deps, w.owner, { business_id: newId(), auto_offer_enabled: false })).rejects.toMatchObject({ status: 404 });
});
