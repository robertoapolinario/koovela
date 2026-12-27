import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { money } from '@koovela/platform-money';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { ownerOf, startCatalogEnv, type CatalogEnv } from '../__tests__/catalog-env.ts';
import { createCombo } from '../combos/combos.ts';
import { domainModule } from '../index.ts';
import { createService, deleteService } from './services.ts';

let env: CatalogEnv;
beforeAll(async () => {
  env = await startCatalogEnv();
}, 180_000);
afterAll(async () => env?.stop());

describe('bloqueio de exclusão de serviço agendado (spec 006, markServiceUsed)', () => {
  it('domainModule registra consumidor para agendamentos e bloqueia exclusão de serviço ou combo agendado', async () => {
    const consumer = (domainModule.consumers ?? []).find(
      (c) =>
        c.topology.exchange === 'scheduling.events' &&
        c.topology.bindings.includes('scheduling.appointment.confirmed.v1') &&
        c.topology.bindings.includes('scheduling.appointment.drafted.v1'),
    );
    expect(consumer).toBeDefined();

    const tId = await env.provision();
    const tdb = env.spaces.tenant(tId);
    const owner = ownerOf(tId);
    const { businessId } = await env.seedBusiness(tId, { slug: `used-${newId().slice(-6)}` });

    const s1 = await createService({ tenant: tdb }, owner, {
      business_id: businessId,
      name: 'Corte',
      duration_min: 30,
      price_kind: 'fixed',
      price: money(8000n),
    });
    const s2 = await createService({ tenant: tdb }, owner, {
      business_id: businessId,
      name: 'Barba',
      duration_min: 20,
      price_kind: 'fixed',
      price: money(5000n),
    });
    const s3 = await createService({ tenant: tdb }, owner, {
      business_id: businessId,
      name: 'Sobrancelha',
      duration_min: 15,
      price_kind: 'fixed',
      price: money(3000n),
    });
    const combo = await createCombo({ tenant: tdb }, owner, {
      business_id: businessId,
      name: 'Corte e Barba',
      steps: [s2.service_id, s3.service_id],
      price: money(7000n),
    });

    // Serviço avulso agendado (confirmed) fica marcado como usado e não pode ser excluído.
    const confirmedSvc = createEnvelope({
      event_type: 'scheduling.appointment.confirmed.v1',
      tenant_id: tId,
      actor: { type: 'user', id: newId() },
      correlation_id: newId(),
      data: { appointment_id: newId(), business_id: businessId, item_kind: 'service', item_id: s1.service_id },
    });
    const handle = (
      await import('./on-appointment-scheduled.ts')
    ).appointmentServiceUsedConsumer(() => env.spaces).handle;

    expect(await handle(null, confirmedSvc)).toBe('marked_service');
    // Repetição é idempotente via catalog_inbox.
    expect(await handle(null, confirmedSvc)).toBe('duplicate');
    await expect(deleteService({ tenant: tdb }, owner, s1.service_id)).rejects.toMatchObject({
      code: 'catalog.service_in_use',
      status: 409,
    });

    // Combo em rascunho marca todos os serviços dos passos como usados.
    const draftedCombo = createEnvelope({
      event_type: 'scheduling.appointment.drafted.v1',
      tenant_id: tId,
      actor: { type: 'user', id: newId() },
      correlation_id: newId(),
      data: { appointment_id: newId(), business_id: businessId, item_kind: 'combo', item_id: combo.combo_id },
    });
    expect(await handle(null, draftedCombo)).toBe('marked_combo');
    await expect(deleteService({ tenant: tdb }, owner, s2.service_id)).rejects.toMatchObject({
      code: 'catalog.service_in_use',
      status: 409,
    });
    await expect(deleteService({ tenant: tdb }, owner, s3.service_id)).rejects.toMatchObject({
      code: 'catalog.service_in_use',
      status: 409,
    });
  });
});
