import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { GW_TOKEN, ownerHeaders, startWorkforceEnv, SVC_TOKEN, type WorkforceEnv } from '../__tests__/workforce-env.ts';
import { workforcePlugin } from '../plugin.ts';
import type { ScheduleItemView } from './schedules.ts';

function mergeDay(schedules: readonly ScheduleItemView[], branchId: string, validFrom: string, day: { weekday: number; start: string; end: string }) {
  const active = schedules
    .filter((s) => s.branch_id === branchId && s.valid_from <= validFrom && (s.valid_to === null || s.valid_to >= validFrom))
    .sort((a, b) => (a.valid_from !== b.valid_from ? b.valid_from.localeCompare(a.valid_from) : b.schedule_id.localeCompare(a.schedule_id)))[0];
  return [...(active?.intervals ?? []).filter((iv) => iv.weekday !== day.weekday), day].sort(
    (a, b) => a.weekday - b.weekday || a.start.localeCompare(b.start),
  );
}

let env: WorkforceEnv;

beforeAll(async () => {
  env = await startWorkforceEnv();
});
afterAll(async () => env?.stop());

async function buildApp() {
  const app = Fastify({ genReqId: () => newId() });
  await app.register(workforcePlugin, {
    db: env.spaces.platform,
    spaces: env.spaces,
    ports: env.ports,
    store: env.store,
    cdnBaseUrl: 'https://cdn.koovela.com',
    maxBytes: 5_000_000,
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
    releaseOn: () => true,
  });
  return app;
}

describe('workforce — escala semanal preserva dias anteriores (007)', () => {
  it('salvar seg–sex com o mesmo valid_from gera horários nos 5 dias e alterar quarta preserva os demais', async () => {
    const tenantId = await env.provision();
    const { businessId, branchIds } = await env.seedBusiness(tenantId, {
      branches: [{ name: 'Matriz SP', timezone: 'America/Sao_Paulo' }],
    });
    const branchId = branchIds[0]!;
    const app = await buildApp();
    const headers = ownerHeaders(tenantId);

    const createPro = await app.inject({
      method: 'POST',
      url: '/v1/tenant/professionals',
      headers,
      payload: { business_id: businessId, display_name: 'Maria', engagement_kind: 'commissioned', start_date: '2026-12-01', branch_ids: [branchId] },
    });
    expect(createPro.statusCode).toBe(201);
    const proId = (createPro.json() as { professional_id: string }).professional_id;

    // 2026-12-28 é segunda-feira
    const validFrom = '2026-12-28';
    for (const weekday of [1, 2, 3, 4, 5]) {
      const listRes = await app.inject({ method: 'GET', url: `/v1/tenant/professionals/${proId}/schedules`, headers });
      expect(listRes.statusCode).toBe(200);
      const current = (listRes.json() as { items: ScheduleItemView[] }).items;
      const intervals = mergeDay(current, branchId, validFrom, { weekday, start: '09:00', end: '18:00' });
      const saveRes = await app.inject({
        method: 'POST',
        url: `/v1/tenant/professionals/${proId}/schedules`,
        headers,
        payload: { branch_id: branchId, valid_from: validFrom, intervals },
      });
      expect(saveRes.statusCode).toBe(201);
    }

    // Verifica que existem intervalos de trabalho nos 5 dias úteis (seg 28/12 a sex 01/01)
    const wi1 = await app.inject({
      method: 'GET',
      url: `/v1/internal/workforce/professionals/${proId}/work-intervals?branch_id=${branchId}&from=2026-12-28T00:00:00Z&to=2027-01-02T23:59:59Z`,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId },
    });
    expect(wi1.statusCode).toBe(200);
    const days1 = (wi1.json() as { intervals: { start: string; end: string }[] }).intervals;
    expect(days1).toHaveLength(5);

    // Altera apenas quarta-feira (weekday 3) para 10:00–16:00
    const listBeforeEdit = await app.inject({ method: 'GET', url: `/v1/tenant/professionals/${proId}/schedules`, headers });
    const edited = mergeDay((listBeforeEdit.json() as { items: ScheduleItemView[] }).items, branchId, validFrom, {
      weekday: 3,
      start: '10:00',
      end: '16:00',
    });
    const saveWed = await app.inject({
      method: 'POST',
      url: `/v1/tenant/professionals/${proId}/schedules`,
      headers,
      payload: { branch_id: branchId, valid_from: validFrom, intervals: edited },
    });
    expect(saveWed.statusCode).toBe(201);

    // Continua com os 5 dias, e quarta está em 10:00–16:00 BRT (13:00–19:00 UTC)
    const wi2 = await app.inject({
      method: 'GET',
      url: `/v1/internal/workforce/professionals/${proId}/work-intervals?branch_id=${branchId}&from=2026-12-28T00:00:00Z&to=2027-01-02T23:59:59Z`,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, 'x-tenant-id': tenantId },
    });
    expect(wi2.statusCode).toBe(200);
    const days2 = (wi2.json() as { intervals: { start: string; end: string }[] }).intervals;
    expect(days2).toHaveLength(5);
    expect(days2[2]).toEqual({
      start: '2026-12-30T13:00:00.000Z',
      end: '2026-12-30T19:00:00.000Z',
    });
  });
});
