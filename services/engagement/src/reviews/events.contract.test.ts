import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import type { Envelope } from '@koovela/platform-outbox';
import { enqueueReviewChange, enqueueReviewRequest } from './events.ts';

/** T004 (CONST IV): os eventos seguem o contrato e não levam o comentário nem o autor. */
interface DataSchema {
  readonly additionalProperties: boolean;
  readonly required: string[];
  readonly properties: Record<string, unknown>;
}
const doc = parse(readFileSync(new URL('../../../../packages/contracts/asyncapi/reviews-events.asyncapi.yaml', import.meta.url), 'utf8')) as {
  components: { messages: Record<string, { payload: { properties: { data: DataSchema } } }> };
};
const schemaOf = (message: string): DataSchema => doc.components.messages[message]!.payload.properties.data;

/** Transação de mentira: guarda o que iria para o outbox. */
function capture() {
  const envs: Envelope[] = [];
  const trx = { insertInto: () => ({ values: (v: { payload: string }) => ({ execute: async () => void envs.push(JSON.parse(v.payload) as Envelope) }) }) };
  return { trx: trx as never, envs };
}
const ID = '01950000-0000-7000-8000-000000000001';
const review = { review_id: ID, appointment_id: ID, business_id: ID, branch_id: ID, professional_id: ID, visibility: 'public' as const };

describe('eventos da avaliação', () => {
  it.each(['submitted', 'edited', 'removed'] as const)('%s leva só os campos do contrato, mesmo que sobre dado do autor', async (change) => {
    const { trx, envs } = capture();
    const leaky = { ...review, rating: 5, comment: 'Meu telefone é 11 91234-5678', author_display: 'Ana S.', consumer_id: 'consumidor-secreto' };
    await enqueueReviewChange(trx, ID, change, leaky);
    const schema = schemaOf('ReviewChanged');
    expect(schema.additionalProperties).toBe(false);
    expect(Object.keys(envs[0]!.data).sort()).toEqual([...schema.required].sort());
    expect(envs[0]!.event_type).toBe(`engagement.review.${change}.v1`);
    expect(JSON.stringify(envs[0])).not.toMatch(/telefone|Ana S|consumidor-secreto/);
    expect(envs[0]!.actor).toEqual({ type: 'system', id: 'svc-engagement' });
  });

  it.each([[1, true], [2, true], [3, false], [5, false]])('nota %i: low_rating=%s', async (rating, low) => {
    const { trx, envs } = capture();
    await enqueueReviewChange(trx, ID, 'submitted', { ...review, rating });
    expect(envs[0]!.data.low_rating).toBe(low);
  });

  it('o pedido de avaliação leva só quem avisar e de que atendimento', async () => {
    const { trx, envs } = capture();
    await enqueueReviewRequest(trx, ID, { appointmentId: ID, consumerId: ID, reminder: true });
    expect(Object.keys(envs[0]!.data).sort()).toEqual([...schemaOf('ReviewRequestDue').required].sort());
  });
});
