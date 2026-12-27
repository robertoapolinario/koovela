import { createEnvelope, newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { NOW, seedWaitlist, startWaitlistEnv, type WaitlistSeed } from '../__tests__/waitlist-seed.ts';
import { expireWaitlistEntries, joinWaitlist, leaveWaitlist, listTenantWaitlist, waitlistEntryTenant, waitlistTenantsOf } from './entry.ts';
import { waitlistAutoCloseConsumer, waitlistConsumerDeactivatedConsumer } from './runtime.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startWaitlistEnv();
});
afterAll(async () => env?.stop());

const stateOf = async (s: WaitlistSeed, entryId: string) =>
  (await s.deps.tenant.selectFrom('scheduling_waitlist_entry').select('state').where('entry_id', '=', uuidToBin(entryId)).executeTakeFirstOrThrow()).state;
async function events(s: WaitlistSeed) {
  const rows = await s.deps.tenant.selectFrom('scheduling_outbox').selectAll().execute();
  return rows
    .map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { event_type: string; data: Record<string, unknown> })
    .filter((e) => e.event_type.startsWith('scheduling.waitlist_entry.'));
}

describe('entrar na fila (T010; REQ-FIL-001 a 003)', () => {
  it('grava o que o consumidor pediu, com nomes e posição, e publica o evento sem dado pessoal', async () => {
    const s = await seedWaitlist(env);
    const consumerId = newId();
    const entry = await joinWaitlist(s.deps, s.join({ consumerId, professionalId: s.proId, dayWindow: { from: '08:00', to: '12:00' } }));
    expect(entry).toMatchObject({
      state: 'active',
      business_name: 'Studio Bela',
      business_slug: s.slug,
      branch_name: 'Pinheiros',
      item_name: 'Corte',
      professional_name: 'Ana Souza',
      period_from: '2026-08-01',
      period_to: '2026-08-08',
      day_window: { from: '08:00', to: '12:00' },
      position: 1,
    });
    expect(await listTenantWaitlist(s.deps, s.tenantId, consumerId)).toEqual([entry]);
    expect(await waitlistTenantsOf(s.deps.platform, consumerId)).toEqual([s.tenantId]);
    const [joined] = await events(s);
    expect(joined?.event_type).toBe('scheduling.waitlist_entry.joined.v1');
    expect(joined?.data).toEqual({ entry_id: entry.entry_id, consumer_id: consumerId, branch_id: s.branchId, state: 'active' });
  });

  it('a posição conta quem chegou antes no mesmo serviço, com período que se cruza e profissional compatível', async () => {
    const s = await seedWaitlist(env);
    const otherPro = newId();
    env.state.eligibleByBranchItem.get(`${s.branchId}:service:${s.itemId}`)!.push({ professional_id: otherPro, person_id: null, display_name: 'Bia', duration_min: null, valid_from: '2026-01-01T00:00:00Z' });
    let tick = 0;
    const join = (over: Parameters<WaitlistSeed['join']>[0]) => joinWaitlist({ ...s.deps, now: () => new Date(NOW.getTime() + tick++ * 1000) }, s.join(over));
    expect((await join({ periodTo: '2026-08-05' })).position).toBe(1);
    expect((await join({ professionalId: otherPro })).position).toBe(2);
    expect((await join({ professionalId: s.proId })).position).toBe(2);
    expect((await join({ periodFrom: '2026-08-20', periodTo: '2026-08-21' })).position).toBe(1);
    expect((await join({})).position).toBe(4);
  });

  it.each([
    ['30 dias a partir de hoje', { periodTo: '2026-08-31' }, null],
    ['31 dias', { periodTo: '2026-09-01' }, { pointer: '/body/period_to', code: 'too_far' }],
    ['começo no passado', { periodFrom: '2026-07-31' }, { pointer: '/body/period_from', code: 'in_past' }],
    ['fim antes do começo', { periodFrom: '2026-08-09' }, { pointer: '/body/period_to', code: 'before_start' }],
    ['faixa invertida', { dayWindow: { from: '12:00', to: '08:00' } }, { pointer: '/body/day_window/to', code: 'before_start' }],
    ['horário específico', { dayWindow: { from: '10:00', to: '10:00' } }, null],
  ])('período: %s', async (_name, over, error) => {
    const s = await seedWaitlist(env);
    const attempt = joinWaitlist(s.deps, s.join(over));
    if (!error) return void (await expect(attempt).resolves.toMatchObject({ state: 'active' }));
    await expect(attempt).rejects.toMatchObject({ code: 'platform.validation_failed', errors: [error] });
    expect(await events(s)).toEqual([]);
  });

  it('"hoje" é o da filial: 23 h em São Paulo ainda aceita a data que em UTC já passou', async () => {
    const s = await seedWaitlist(env);
    const late = new Date('2026-08-02T02:00:00.000Z');
    await expect(joinWaitlist({ ...s.deps, now: () => late }, s.join({ periodFrom: '2026-08-01', periodTo: '2026-08-01' }))).resolves.toMatchObject({ state: 'active' });
  });

  it('a 4ª entrada ativa no negócio é recusada, mesmo com pedidos simultâneos; sair libera o lugar', async () => {
    const s = await seedWaitlist(env);
    const consumerId = newId();
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => joinWaitlist(s.deps, s.join({ consumerId }))));
    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok).toHaveLength(3);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: 'waitlist.limit_reached', status: 409 });
    expect(await listTenantWaitlist(s.deps, s.tenantId, consumerId)).toHaveLength(3);

    // Outro negócio do mesmo tenant tem o limite dele.
    const other = await seedWaitlist(env, s.tenantId);
    await expect(joinWaitlist(other.deps, other.join({ consumerId }))).resolves.toMatchObject({ position: 1 });

    const entryId = ok[0]!.value.entry_id;
    await leaveWaitlist(s.deps, { tenantId: s.tenantId, consumerId, entryId, correlationId: newId() });
    await expect(joinWaitlist(s.deps, s.join({ consumerId }))).resolves.toMatchObject({ state: 'active' });
  });

  it('recusa filial pausada, serviço oculto, serviço de outra filial, profissional que não atende e endereço de outro negócio', async () => {
    const s = await seedWaitlist(env);
    const other = await seedWaitlist(env, s.tenantId);
    await expect(joinWaitlist(s.deps, s.join({ itemId: newId() }))).rejects.toMatchObject({ code: 'platform.not_found' });
    await expect(joinWaitlist(s.deps, s.join({ professionalId: newId() }))).rejects.toMatchObject({ code: 'platform.not_found' });
    await expect(joinWaitlist(s.deps, s.join({ branchId: newId() }))).rejects.toMatchObject({ code: 'platform.not_found' });
    await expect(joinWaitlist(s.deps, s.join({ slug: other.slug }))).rejects.toMatchObject({ code: 'platform.not_found' });
    env.state.invisiblePublicItems.add(s.itemId);
    await expect(joinWaitlist(s.deps, s.join())).rejects.toMatchObject({ code: 'platform.not_found' });
    env.state.invisiblePublicItems.delete(s.itemId);
    const [business] = env.state.businessesByTenant.get(s.tenantId)!;
    Object.assign(business!.branches[0]!, { state: 'paused' });
    await expect(joinWaitlist(s.deps, s.join())).rejects.toMatchObject({ code: 'scheduling.branch_not_bookable', status: 422 });
  });
});

describe('sair e vencer (REQ-FIL-002)', () => {
  it('sai uma vez, some da lista e do índice, e a segunda saída não encontra a entrada', async () => {
    const s = await seedWaitlist(env);
    const consumerId = newId();
    const { entry_id: entryId } = await joinWaitlist(s.deps, s.join({ consumerId }));
    expect(await waitlistEntryTenant(s.deps.platform, newId(), entryId)).toBeNull();
    expect(await waitlistEntryTenant(s.deps.platform, consumerId, entryId)).toBe(s.tenantId);
    const leave = () => leaveWaitlist(s.deps, { tenantId: s.tenantId, consumerId, entryId, correlationId: newId() });
    await leave();
    expect(await stateOf(s, entryId)).toBe('cancelled');
    expect(await listTenantWaitlist(s.deps, s.tenantId, consumerId)).toEqual([]);
    expect(await waitlistTenantsOf(s.deps.platform, consumerId)).toEqual([]);
    await expect(leave()).rejects.toMatchObject({ code: 'platform.not_found', status: 404 });
    expect((await events(s)).map((e) => e.event_type)).toEqual(expect.arrayContaining(['scheduling.waitlist_entry.cancelled.v1']));
    expect(await events(s)).toHaveLength(2);
  });

  it('vence no fim do último dia, no fuso da filial, e publica uma vez', async () => {
    const s = await seedWaitlist(env);
    const { entry_id: entryId } = await joinWaitlist(s.deps, s.join({ periodTo: '2026-08-02' }));
    const at = (iso: string) => expireWaitlistEntries({ ...s.deps, now: () => new Date(iso) }, s.tenantId);
    expect(await at('2026-08-03T02:59:59.000Z')).toBe(0);
    expect(await stateOf(s, entryId)).toBe('active');
    expect(await at('2026-08-03T03:00:00.000Z')).toBe(1);
    expect(await stateOf(s, entryId)).toBe('expired');
    expect(await at('2026-08-03T03:00:01.000Z')).toBe(0);
    expect((await events(s)).filter((e) => e.event_type === 'scheduling.waitlist_entry.expired.v1')).toHaveLength(1);
  });
});

describe('encerramento automático (REQ-FIL-004)', () => {
  const confirmed = (s: WaitlistSeed, consumerId: string, over: Record<string, unknown> = {}, occurredAt = new Date(NOW.getTime() + 60_000)) => ({
    ...createEnvelope({
      event_type: 'scheduling.appointment.confirmed.v1',
      tenant_id: s.tenantId,
      actor: { type: 'user', id: consumerId },
      correlation_id: newId(),
      // 22 h de 8/8 em São Paulo, já dia 9 em UTC.
      data: { consumer_id: consumerId, business_id: s.businessId, item_kind: 'service', item_id: s.itemId, start_at: '2026-08-09T01:00:00.000Z', timezone: 'America/Sao_Paulo', ...over },
    }),
    occurred_at: occurredAt.toISOString(),
  });
  const consumer = () => waitlistAutoCloseConsumer(() => env.spaces);

  it('agendar o mesmo serviço no período, por outro caminho, encerra a entrada uma vez só', async () => {
    const s = await seedWaitlist(env);
    const consumerId = newId();
    const mine = await joinWaitlist(s.deps, s.join({ consumerId }));
    const someoneElse = await joinWaitlist(s.deps, s.join());
    const env1 = confirmed(s, consumerId);
    expect(await consumer().handle(null, env1)).toBe('applied');
    expect(await consumer().handle(null, env1)).toBe('duplicate');
    expect(await stateOf(s, mine.entry_id)).toBe('closed_auto');
    expect(await stateOf(s, someoneElse.entry_id)).toBe('active');
    expect(await waitlistTenantsOf(s.deps.platform, consumerId)).toEqual([]);
    expect((await events(s)).filter((e) => e.event_type === 'scheduling.waitlist_entry.closed_auto.v1')).toHaveLength(1);
  });

  it.each([
    ['fora do período', { start_at: '2026-08-09T15:00:00.000Z' }, undefined],
    ['outro serviço', { item_id: newId() }, undefined],
    ['agendou antes de entrar na fila', {}, new Date(NOW.getTime() - 60_000)],
  ])('não encerra: %s', async (_name, over, at) => {
    const s = await seedWaitlist(env);
    const consumerId = newId();
    const { entry_id: entryId } = await joinWaitlist(s.deps, s.join({ consumerId }));
    await consumer().handle(null, confirmed(s, consumerId, over, at));
    expect(await stateOf(s, entryId)).toBe('active');
  });

  it('conta excluída (LGPD) encerra as entradas em todos os tenants e apaga o índice', async () => {
    const [a, b] = [await seedWaitlist(env), await seedWaitlist(env)];
    const consumerId = newId();
    const entryA = await joinWaitlist(a.deps, a.join({ consumerId }));
    const entryB = await joinWaitlist(b.deps, b.join({ consumerId }));
    const deleted = createEnvelope({ event_type: 'identity.consumer.deactivated.v1', tenant_id: null, actor: { type: 'system', id: newId() }, correlation_id: newId(), data: { consumer_id: consumerId } });
    expect(await waitlistConsumerDeactivatedConsumer(() => env.spaces).handle(null, deleted)).toBe('applied');
    expect([await stateOf(a, entryA.entry_id), await stateOf(b, entryB.entry_id)]).toEqual(['cancelled', 'cancelled']);
    expect(await waitlistTenantsOf(a.deps.platform, consumerId)).toEqual([]);
  });
});
