import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import {
  GW_TOKEN,
  startSchedulingEnv,
  SVC_TOKEN,
  type SchedulingEnv,
} from '../__tests__/scheduling-env.ts';
import { seed } from '../__tests__/series-seed.ts';
import { testNoteCrypto } from '../crypto.ts';
import { schedulingPlugin } from '../plugin.ts';
import { materializeSeries } from '../series/materializer.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

describe('estados dos agendamentos para as métricas da 012 (REQ-PAG-073)', () => {
  it('devolve o estado de cada agendamento do tenant, ignora ids de fora e exige o token de serviço', async () => {
    const s = await seed(env, {});
    await materializeSeries(s.deps, {
      tenantId: s.tenantId,
      seriesId: s.seriesId,
      correlationId: newId(),
    });
    const [done, open] = await s.deps.tenant
      .selectFrom('scheduling_appointment')
      .select('appointment_id')
      .where('consumer_id', '=', uuidToBin(s.consumerId))
      .orderBy('start_at')
      .limit(2)
      .execute();
    await s.deps.tenant
      .updateTable('scheduling_appointment')
      .set({ state: 'CONCLUIDO' })
      .where('appointment_id', '=', done!.appointment_id)
      .execute();

    const app = Fastify();
    await app.register(schedulingPlugin, {
      spaces: env.spaces,
      ports: env.ports,
      crypto: testNoteCrypto(),
      gatewayToken: GW_TOKEN,
      serviceToken: SVC_TOKEN,
    });
    await app.ready();
    const url = '/v1/internal/scheduling/appointments/states';
    const doneId = binToUuid(done!.appointment_id);
    const openId = binToUuid(open!.appointment_id);
    const stranger = randomUUID();

    const anon = await app.inject({
      method: 'POST',
      url,
      headers: { [TENANT_HEADER]: s.tenantId },
      payload: { appointment_ids: [doneId] },
    });
    expect(anon.statusCode).toBe(401);

    const res = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, [TENANT_HEADER]: s.tenantId },
      payload: { appointment_ids: [doneId, openId, stranger] },
    });
    expect(res.statusCode, res.body).toBe(200);
    const states = new Map(
      (res.json() as { items: { appointment_id: string; state: string }[] }).items.map((i) => [
        i.appointment_id,
        i.state,
      ]),
    );
    expect(states.get(doneId)).toBe('CONCLUIDO');
    expect(states.get(openId)).not.toBe('CONCLUIDO');
    expect(states.has(stranger)).toBe(false);

    const empty = await app.inject({
      method: 'POST',
      url,
      headers: { authorization: `Bearer ${SVC_TOKEN}`, [TENANT_HEADER]: s.tenantId },
      payload: { appointment_ids: [] },
    });
    expect(empty.statusCode).toBe(400);
    await app.close();
  });
});
