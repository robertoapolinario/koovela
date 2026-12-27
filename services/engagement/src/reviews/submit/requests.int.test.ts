import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, newId, type Publisher } from '@koovela/platform-outbox';
import { appointment, appointmentEvent, completedEvent, outboxOf, startEngagementEnv, type Appointment, type EngagementEnv } from '../../__tests__/engagement-env.ts';
import { applySchedulingEvent } from '../../events/scheduling.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { tenantOutboxRelay } from '../events.ts';
import { reviewRequestsJob } from './requests.ts';
import { ReviewSubmission } from './submit.ts';

/** Pedido 2 h depois da conclusão, um lembrete no 3º dia, e a cada 5 vezes na série (T008/T011; REQ-AVA-002/005). */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = new Date('2026-11-28T14:00:00Z');
const after = (ms: number) => new Date(T0.getTime() + ms);

let env: EngagementEnv;
let spaces: EngagementSpaces;
beforeAll(async () => {
  env = await startEngagementEnv();
  spaces = env.openSpaces();
});
afterAll(() => env?.stop());

const run = (now: Date, enabled = true) => reviewRequestsJob({ spaces: () => spaces, enabled: async () => () => enabled, now: () => now }).run(spaces.global);
const requests = async (tenantId: string) =>
  (await outboxOf(spaces, tenantId)).filter((e) => e.env.event_type === 'engagement.review_request.due.v1').map((e) => e.env.data as { appointment_id: string; consumer_id: string; reminder: boolean });

async function completed(tenantId: string, at = T0): Promise<Appointment> {
  const a = appointment(tenantId);
  await applySchedulingEvent(spaces, completedEvent(a, at));
  return a;
}

describe('pedido e lembrete', () => {
  it('sai uma vez às 2 h e uma vez no 3º dia, mesmo com rodadas repetidas', async () => {
    const tenantId = await env.provision();
    const a = await completed(tenantId);
    await run(after(2 * HOUR - 1));
    expect(await requests(tenantId)).toEqual([]);
    await Promise.all([run(after(2 * HOUR)), run(after(2 * HOUR))]);
    expect(await requests(tenantId)).toEqual([{ appointment_id: a.appointmentId, consumer_id: a.consumerId, reminder: false }]);
    await run(after(3 * DAY - 1));
    expect(await requests(tenantId)).toHaveLength(1);
    await run(after(3 * DAY));
    await run(after(4 * DAY));
    expect((await requests(tenantId)).map((r) => r.reminder)).toEqual([false, true]);
  });

  it('o evento de conclusão repetido não cria outro pedido', async () => {
    const tenantId = await env.provision();
    const a = appointment(tenantId);
    const event = completedEvent(a, T0);
    expect(await applySchedulingEvent(spaces, event)).toBe(true);
    expect(await applySchedulingEvent(spaces, event)).toBe(false);
    await run(after(2 * HOUR));
    expect(await requests(tenantId)).toHaveLength(1);
  });

  it('quem já avaliou não recebe pedido nem lembrete', async () => {
    const tenantId = await env.provision();
    const [before, between] = [await completed(tenantId), await completed(tenantId)];
    const submission = new ReviewSubmission({ spaces, ports: () => ({ consumer: async () => ({ name: 'Ana', pre_registered: false }), businesses: async () => [] }), enabled: async () => () => true, now: () => after(HOUR) });
    const input = { rating: 5, tags: [], comment: null, show_first_name: true };
    await submission.submit(before.consumerId, before.appointmentId, input, newId());
    await run(after(2 * HOUR));
    await submission.submit(between.consumerId, between.appointmentId, input, newId());
    await run(after(3 * DAY));
    expect((await requests(tenantId)).map((r) => r.appointment_id)).toEqual([between.appointmentId]);
  });

  it('falta e cancelamento não geram pedido', async () => {
    const tenantId = await env.provision();
    await applySchedulingEvent(spaces, appointmentEvent(appointment(tenantId), 'no_show', 'NO_SHOW', T0));
    await applySchedulingEvent(spaces, appointmentEvent(appointment(tenantId), 'cancelled_by_consumer', 'CANCELADO_USUARIO', T0));
    await run(after(DAY));
    expect(await requests(tenantId)).toEqual([]);
  });

  it('com a função desligada o pedido é descartado, e ligá-la depois não dispara os atrasados', async () => {
    const tenantId = await env.provision();
    await completed(tenantId);
    await run(after(2 * HOUR), false);
    await run(after(3 * DAY), true);
    expect(await requests(tenantId)).toEqual([]);
  });

  it('depois de uma parada longa, sai só o pedido, e nada depois dos 14 dias', async () => {
    const tenantId = await env.provision();
    await completed(tenantId);
    await run(after(5 * DAY));
    await run(after(6 * DAY));
    expect((await requests(tenantId)).map((r) => r.reminder)).toEqual([false]);
    const late = await env.provision();
    await completed(late);
    await run(after(14 * DAY));
    expect(await requests(late)).toEqual([]);
  });
});

it('na série, o pedido sai na 5ª e na 10ª ocorrência concluída', async () => {
  const tenantId = await env.provision();
  const seriesId = newId();
  const done: string[] = [];
  for (let i = 0; i < 11; i += 1) {
    const a = appointment(tenantId);
    await applySchedulingEvent(
      spaces,
      createEnvelope({
        event_type: 'scheduling.series_occurrence.materialized.v1', tenant_id: tenantId, actor: { type: 'system', id: 'scheduling-series' }, correlation_id: newId(),
        data: { series_id: seriesId, sequence: i + 1, appointment_id: a.appointmentId, planned_start: T0.toISOString(), reason: null },
      }),
    );
    // Uma ocorrência a que o cliente faltou não entra na conta.
    if (i === 2) await applySchedulingEvent(spaces, appointmentEvent(a, 'no_show', 'NO_SHOW', T0));
    else {
      await applySchedulingEvent(spaces, completedEvent(a, T0));
      done.push(a.appointmentId);
    }
  }
  await run(after(2 * HOUR));
  expect((await requests(tenantId)).map((r) => r.appointment_id).sort()).toEqual([done[4], done[9]].sort());
});

it('o relay publica os eventos de cada tenant em engagement.events, com o tenant no cabeçalho', async () => {
  const tenantId = await env.provision();
  await completed(tenantId);
  await run(after(2 * HOUR));
  const sent: { exchange: string; key: string; tenant: unknown }[] = [];
  const publisher: Publisher = { publish: async (exchange, key, _body, headers) => void sent.push({ exchange, key, tenant: headers['x-tenant-id'] }) };
  await tenantOutboxRelay(() => spaces)(spaces.global as never, publisher);
  expect(sent.filter((s) => s.tenant === tenantId)).toEqual([{ exchange: 'engagement.events', key: 'engagement.review_request.due.v1', tenant: tenantId }]);
  sent.length = 0;
  await tenantOutboxRelay(() => spaces)(spaces.global as never, publisher);
  expect(sent).toEqual([]);
});
