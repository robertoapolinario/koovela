import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId, type Envelope } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { withFlag } from '@koovela/testing/with-flag';
import type { SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { seedWaitlist, startWaitlistEnv, type WaitlistSeed } from '../__tests__/waitlist-seed.ts';
import { upsertConsumerAppointmentIndex } from '../projections/consumer-index.ts';
import { listOfferOptins, offerOptinConsumerDeactivatedConsumer, offerOptinFor, setOfferOptins, unsubscribeOfferOptin, type OptinDeps, type SetOptinsInput } from './optin.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

/** T034 (spec 014, REQ-FIL-040 a 042 e 060): consentimento de ofertas por estabelecimento e canal. */
let env: SchedulingEnv;
beforeAll(async () => {
  env = await startWaitlistEnv();
});
afterAll(() => env?.stop());

const T0 = new Date('2026-08-03T13:00:00.000Z');
const T1 = new Date('2026-08-04T13:00:00.000Z');
const deps = (over: Partial<OptinDeps> = {}): OptinDeps => ({ spaces: env.spaces, ports: env.ports, released: () => true, now: () => T0, ...over });

/** Negócio em que a pessoa tem um agendamento. */
async function visited(consumerId: string, over: { readonly health?: boolean; readonly name?: string } = {}): Promise<WaitlistSeed> {
  const s = await seedWaitlist(env);
  const list = env.state.businessesByTenant.get(s.tenantId)!;
  env.state.businessesByTenant.set(s.tenantId, list.map((b) => ({ ...b, health_restrictions: over.health ?? false, name: over.name ?? b.name })));
  await upsertConsumerAppointmentIndex(env.spaces.projections, {
    consumer_id: consumerId, tenant_id: s.tenantId, appointment_id: newId(), item_kind: 'service', item_id: s.itemId, business_name: 'Studio Bela', business_slug: s.slug,
    branch_id: s.branchId, branch_name: 'Pinheiros', service_name: 'Corte', professional_id: s.proId, professional_display_name: 'Ana Souza', start_at: T0, end_at: T1, timezone: 'America/Sao_Paulo', state: 'CONFIRMADO',
  });
  return s;
}
const input = (s: WaitlistSeed, consumerId: string, channels: SetOptinsInput['channels'], textVersion = 'offers-confirm-v1'): SetOptinsInput => ({ consumerId, businessId: s.businessId, channels, textVersion, device: 'consumer_app', correlationId: newId() });
const rows = (s: WaitlistSeed) => env.spaces.tenant(s.tenantId).selectFrom('scheduling_offer_optin').selectAll().orderBy('channel').execute();
const events = async (s: WaitlistSeed) =>
  (await env.spaces.tenant(s.tenantId).selectFrom('scheduling_outbox').select(['event_type', 'payload']).orderBy('event_id').execute())
    .filter((r) => r.event_type.startsWith('scheduling.offers_opt_in'))
    .map((r) => [r.event_type.split('.')[2], ((typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { data: { channel: string } }).data.channel]);

it('o padrão é não; aceitar guarda estabelecimento, canal, versão do texto e horário', async () => {
  const consumerId = newId();
  const s = await visited(consumerId);
  expect(await listOfferOptins(deps(), consumerId)).toEqual([]);
  expect(await offerOptinFor(deps(), consumerId, s.businessId)).toEqual({ business_id: s.businessId, business_name: 'Studio Bela', channels: [] });
  expect(await rows(s)).toEqual([]);

  await setOfferOptins(deps(), input(s, consumerId, ['push']));
  expect(await rows(s)).toMatchObject([{ consumer_id: uuidToBin(consumerId), business_id: uuidToBin(s.businessId), channel: 'push', text_version: 'offers-confirm-v1', device: 'consumer_app', opted_in_at: T0, opted_out_at: null }]);

  // Trocar de canal desliga o antigo e registra quando; o que já estava ligado não é regravado.
  const later = deps({ now: () => T1 });
  await setOfferOptins(later, input(s, consumerId, ['push', 'email'], 'offers-profile-v1'));
  await setOfferOptins(later, input(s, consumerId, ['email'], 'offers-profile-v1'));
  expect((await rows(s)).map((r) => [r.channel, r.text_version, r.opted_in_at, r.opted_out_at])).toEqual([
    ['email', 'offers-profile-v1', T1, null],
    ['push', 'offers-confirm-v1', T0, T1],
  ]);
  expect(await events(s)).toEqual([['granted', 'push'], ['granted', 'email'], ['revoked', 'push']]);
});

it('o banco recusa WhatsApp', async () => {
  const s = await visited(newId());
  const bad = { consumer_id: uuidToBin(newId()), business_id: uuidToBin(s.businessId), channel: 'whatsapp' as never, text_version: 'v1', device: 'consumer_app' as const, opted_in_at: T0, opted_out_at: null };
  await expect(env.spaces.tenant(s.tenantId).insertInto('scheduling_offer_optin').values(bad).execute()).rejects.toThrow(/chk_offer_optin_channel/);
});

it('o descadastro em um clique vale para um canal só, com a função desligada, e pode ser repetido', async () => {
  const consumerId = newId();
  const s = await visited(consumerId);
  await setOfferOptins(deps(), input(s, consumerId, ['push', 'sms']));
  const target = { tenantId: s.tenantId, consumerId, businessId: s.businessId, channel: 'sms' } as const;
  await unsubscribeOfferOptin(deps({ now: () => T1, released: () => false }), target, newId());
  await unsubscribeOfferOptin(deps({ now: () => T1 }), target, newId());
  expect((await rows(s)).map((r) => [r.channel, r.opted_out_at])).toEqual([['push', null], ['sms', T1]]);
  expect((await events(s)).filter(([kind]) => kind === 'revoked')).toEqual([['revoked', 'sms']]);
});

it('o perfil junta os negócios da pessoa, e um tenant não vê os de outro', async () => {
  const [ana, bia] = [newId(), newId()];
  const [a, b] = [await visited(ana, { name: 'Studio Bela' }), await visited(ana, { name: 'Barbearia Norte' })];
  await setOfferOptins(deps(), input(a, ana, ['push', 'email']));
  await setOfferOptins(deps(), input(b, ana, ['push']));
  expect((await listOfferOptins(deps(), ana)).map((v) => [v.business_name, v.channels])).toEqual([['Barbearia Norte', ['push']], ['Studio Bela', ['push', 'email']]]);
  expect(await listOfferOptins(deps(), bia)).toEqual([]);
  expect(await rows(a)).toHaveLength(2);
  expect((await rows(a)).every((r) => r.business_id.equals(uuidToBin(a.businessId)))).toBe(true);
  // Só quem já agendou ali pode escolher.
  await expect(setOfferOptins(deps(), input(a, bia, ['push']))).rejects.toMatchObject({ code: 'platform.not_found' });
});

it('em saúde não há pergunta nem consentimento, mas dá para desligar', async () => {
  const consumerId = newId();
  const s = await visited(consumerId, { health: true });
  expect(await offerOptinFor(deps(), consumerId, s.businessId)).toBeNull();
  await expect(setOfferOptins(deps(), input(s, consumerId, ['push']))).rejects.toMatchObject({ code: 'idle.not_allowed_in_health' });
  expect((await setOfferOptins(deps(), input(s, consumerId, []))).channels).toEqual([]);
});

it('conta excluída: revoga em todos os negócios e apaga o índice', async () => {
  const consumerId = newId();
  const [a, b] = [await visited(consumerId), await visited(consumerId)];
  await setOfferOptins(deps(), input(a, consumerId, ['push']));
  await setOfferOptins(deps(), input(b, consumerId, ['sms']));
  const consumer = offerOptinConsumerDeactivatedConsumer(() => env.spaces);
  expect(await consumer.handle(null, { event_id: newId(), correlation_id: newId(), data: { consumer_id: consumerId } } as unknown as Envelope)).toBe('applied');
  expect([...(await rows(a)), ...(await rows(b))].every((r) => r.opted_out_at !== null)).toBe(true);
  expect(await listOfferOptins(deps(), consumerId)).toEqual([]);
});

withFlag('scheduling.idle', [true, false], (on) => {
  it(on ? 'pergunta e registra' : 'não pergunta, não lista e não registra (T043)', async () => {
    const consumerId = newId();
    const s = await visited(consumerId);
    const d = deps({ released: () => on });
    if (!on) {
      expect(await offerOptinFor(d, consumerId, s.businessId)).toBeNull();
      await expect(setOfferOptins(d, input(s, consumerId, ['push']))).rejects.toMatchObject({ code: 'platform.not_found' });
      return;
    }
    expect((await setOfferOptins(d, input(s, consumerId, ['push']))).channels).toEqual(['push']);
    expect(await listOfferOptins(d, consumerId)).toHaveLength(1);
  });
});
