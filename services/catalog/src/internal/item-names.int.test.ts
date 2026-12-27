import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { money } from '@koovela/platform-money';
import { ownerOf, startCatalogEnv, type CatalogEnv } from '../__tests__/catalog-env.ts';
import { createCombo } from '../combos/combos.ts';
import { createService } from '../services/services.ts';
import { getComboPlan, getServiceVersionAt } from './resolve.ts';

// A agenda grava o nome do serviço no agendamento a partir destas consultas; sem o nome, o cliente via só "Serviço".
let env: CatalogEnv;
beforeAll(async () => {
  env = await startCatalogEnv();
}, 180_000);
afterAll(async () => env?.stop());

describe('nome do item nas consultas internas da agenda', () => {
  it('a versão do serviço e o plano do combo levam o nome cadastrado', async () => {
    const tenantId = await env.provision();
    const tenant = env.spaces.tenant(tenantId);
    const owner = ownerOf(tenantId);
    const { businessId, branchIds } = await env.seedBusiness(tenantId, { branches: [{ name: 'Sede', state: 'active' }] });
    const now = () => new Date('2026-12-01T10:00:00.000Z');
    const at = new Date('2026-12-02T10:00:00.000Z');
    const service = (name: string) => createService({ tenant, now }, owner, { business_id: businessId, name, duration_min: 30, prep_min: 0, cleanup_min: 0, price_kind: 'fixed', price: money(5000n) });
    const a = await service('Hidratação');
    const b = await service('Escova');
    const combo = await createCombo({ tenant, now }, owner, { business_id: businessId, name: 'Dia de cuidado', steps: [a.service_id, b.service_id], gap_min: 0, price: money(9000n) });

    expect(await getServiceVersionAt({ tenant, tenantId }, a.service_id, branchIds[0]!, at)).toMatchObject({ service_id: a.service_id, name: 'Hidratação' });
    expect(await getComboPlan({ tenant, tenantId }, combo.combo_id, branchIds[0]!, at)).toMatchObject({ name: 'Dia de cuidado' });
  });
});
