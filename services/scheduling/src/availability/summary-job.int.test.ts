import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startSchedulingEnv, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { seed, type Seeded } from '../__tests__/series-seed.ts';

const ref = vi.hoisted(() => ({ env: undefined as SchedulingEnv | undefined }));
vi.mock('../tenant-db.ts', async (original) => ({ ...(await original<typeof import('../tenant-db.ts')>()), sharedSpaces: () => ref.env!.spaces }));
vi.mock('../plugin.ts', async (original) => ({ ...(await original<typeof import('../plugin.ts')>()), workerPorts: () => ref.env!.ports }));

import { domainModule } from '../index.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv();
  ref.env = env;
});
afterAll(async () => env?.stop());

const book = (s: Seeded) =>
  s.deps.tenant
    .insertInto('scheduling_appointment')
    .values({
      appointment_id: uuidToBin(newId()), business_id: uuidToBin(s.businessId), branch_id: uuidToBin(s.branchId), consumer_id: uuidToBin(s.consumerId),
      professional_id: uuidToBin(s.proId), item_kind: 'service', item_id: uuidToBin(s.itemId), occupancy_id: null, state: 'CONCLUIDO',
      start_at: new Date(), end_at: new Date(Date.now() + 1_800_000), timezone: 'America/Sao_Paulo', origin: 'direct', channel: 'consumer_app',
      consumer_chose_professional: true, rescheduled_from_id: null, frozen: JSON.stringify({}), price_snapshot_cents: 10_000n, final_amount_cents: null,
      currency: 'BRL', recorded_offline: false, note: null, created_by: uuidToBin(s.consumerId),
    } as never)
    .execute();

const summaries = (s: Seeded) => env.spaces.tenant(s.tenantId).selectFrom('scheduling_outbox').select('event_type').where('event_type', '=', 'scheduling.availability_summary.changed.v1').execute();

it('D8: a filial cujo serviço ficou sem versão não impede o resumo dos outros negócios', async () => {
  const all = [await seed(env, {}), await seed(env, {}), await seed(env, {})].sort((a, b) => (a.tenantId < b.tenantId ? -1 : 1));
  for (const s of all) await book(s);
  // O primeiro da rodada falha: é o caso que parava os seguintes.
  env.state.services.delete(all[0]!.itemId);

  const job = domainModule.jobs!.find((j) => j.name === 'availability-summary')!;
  expect(await job.run(env.root as never)).toBe(2);
  expect((await Promise.all(all.map(summaries))).map((rows) => rows.length)).toEqual([0, 1, 1]);
});
