import { readAuditOutbox } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ownerCaller, startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { NOW, seed } from '../__tests__/series-seed.ts';
import { getSeriesSettings, updateSeriesSettings, type SeriesSettingsDeps } from './settings.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: false });
});
afterAll(async () => env?.stop());

async function world() {
  const s = await seed(env, {});
  const deps: SeriesSettingsDeps = { tenant: s.deps.tenant, tenancy: env.ports.tenancy, now: () => NOW };
  return { ...s, settings: deps };
}

describe('configuração das séries do negócio (T047; REQ-SER-002/043)', () => {
  it('sem linha valem os padrões; alterar um campo mantém o outro e audita uma vez', async () => {
    const w = await world();
    expect(await getSeriesSettings(w.settings, w.tenantId, w.businessId)).toEqual({
      business_id: w.businessId,
      consumer_create_allowed: true,
      no_show_pause_threshold: 2,
      updated_at: null,
    });

    const owner = ownerCaller(w.tenantId);
    await updateSeriesSettings(w.settings, owner, { business_id: w.businessId, consumer_create_allowed: false });
    await updateSeriesSettings(w.settings, owner, { business_id: w.businessId, no_show_pause_threshold: 4 });

    expect(await getSeriesSettings(w.settings, w.tenantId, w.businessId)).toEqual({
      business_id: w.businessId,
      consumer_create_allowed: false,
      no_show_pause_threshold: 4,
      updated_at: NOW.toISOString(),
    });
    const row = await w.deps.tenant.selectFrom('scheduling_series_settings').selectAll().where('business_id', '=', uuidToBin(w.businessId)).executeTakeFirstOrThrow();
    expect(Buffer.compare(row.updated_by!, uuidToBin(owner.accountId))).toBe(0);

    const audits = (await readAuditOutbox(w.deps.tenant, 'scheduling')).filter((a) => a.action === 'scheduling.series.configure');
    expect(audits).toHaveLength(2);
    expect(audits[1]).toMatchObject({ category: 'tenant_admin', result: 'allowed', target: { type: 'business', id: w.businessId } });
  });

  it('negócio que não é do estabelecimento responde 404 e nada é gravado', async () => {
    const w = await world();
    const other = await world();
    const input = { business_id: other.businessId, consumer_create_allowed: false };
    await expect(updateSeriesSettings(w.settings, ownerCaller(w.tenantId), input)).rejects.toMatchObject({ code: 'platform.not_found', status: 404 });
    await expect(getSeriesSettings(w.settings, w.tenantId, newId())).rejects.toMatchObject({ code: 'platform.not_found' });
    expect(await w.deps.tenant.selectFrom('scheduling_series_settings').selectAll().execute()).toEqual([]);
  });
});
