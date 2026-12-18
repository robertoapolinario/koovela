import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { listAffectedAppointments } from '../agenda/affected.ts';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { seed } from '../__tests__/series-seed.ts';
import type { Caller } from '../context.ts';
import { materializeSeries } from './materializer.ts';
import { seriesMarksFor } from './on-affected.ts';

let env: SchedulingEnv;

beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

describe('afetados marcados com a série (T020; REQ-SER-023)', () => {
  it('ocorrência de série traz series_id e sequence; agendamento fora de série não ganha marca', async () => {
    const s = await seed(env, {});
    await materializeSeries(s.deps, { tenantId: s.tenantId, seriesId: s.seriesId, correlationId: newId() });
    const occ = await s.deps.tenant
      .selectFrom('scheduling_series_occurrence')
      .select(['sequence', 'appointment_id'])
      .where('series_id', '=', uuidToBin(s.seriesId))
      .where('appointment_id', 'is not', null)
      .orderBy('sequence')
      .execute();
    const second = occ.find((o) => o.sequence === 2)!;
    await s.deps.tenant
      .insertInto('scheduling_affected_appointment')
      .values({ appointment_id: second.appointment_id!, cause: 'time_off', detected_at: new Date(), resolution: null, resolved_at: null })
      .execute();

    const caller: Caller = { accountId: newId(), tenantId: s.tenantId, roles: ['owner'], branchScope: null, ip: '127.0.0.1', requestId: newId(), correlationId: newId() };
    const items = await listAffectedAppointments(s.deps.tenant, { caller });
    expect(items.find((i) => i.appointment_id === binToUuid(second.appointment_id!))).toMatchObject({ series_id: s.seriesId, sequence: 2 });

    // agendamento fora de série: nenhuma marca, e a lista não ganha os campos
    const loose = uuidToBin(newId());
    const marks = await seriesMarksFor(s.deps.tenant, [loose, second.appointment_id!]);
    expect(marks.has(binToUuid(loose))).toBe(false);
    expect(marks.size).toBe(1);
  });
});
