import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { expect, it } from 'vitest';
import { parse } from 'yaml';
import type { Envelope } from '@koovela/platform-outbox';
import { enqueueDecision, enqueueReportOpened, enqueueReviewChange } from '../events.ts';

/** Eventos da história 4 (spec 016) no formato do contrato, sem campo a mais. */
const doc = parse(readFileSync(new URL('../../../../../packages/contracts/asyncapi/reviews-events.asyncapi.yaml', import.meta.url), 'utf8')) as {
  components: { messages: Record<string, { payload: { properties: { data: object } } }> };
};
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
const ID = '01950000-0000-7000-8000-000000000001';

async function errorsOf(message: string, publish: (trx: never) => Promise<void>): Promise<unknown> {
  const sent: Envelope[] = [];
  await publish({ insertInto: () => ({ values: (v: { payload: string }) => ({ execute: async () => void sent.push(JSON.parse(v.payload) as Envelope) }) }) } as never);
  const validate = ajv.compile(doc.components.messages[message]!.payload.properties.data);
  return validate(sent[0]?.data) ? null : validate.errors;
}

it('retenção, com o motivo', async () => {
  const review = { review_id: ID, appointment_id: ID, business_id: ID, branch_id: ID, professional_id: null, visibility: 'public' as const, rating: 1, hold_reason: 'offensive' as const };
  expect(await errorsOf('ReviewChanged', (trx) => enqueueReviewChange(trx, ID, 'held', review))).toBeNull();
});

it('denúncia aberta', async () => {
  expect(await errorsOf('ReviewReportOpened', (trx) => enqueueReportOpened(trx, ID, { reportId: ID, reviewId: ID, reason: 'spam', dueAt: new Date() }))).toBeNull();
});

it.each([null, ID])('decisão, com a denúncia %s', async (reportId) => {
  const decision = { reviewId: ID, reportId, appointmentId: ID, branchId: ID, decision: 'keep' as const, reason: 'É uma opinião.' };
  expect(await errorsOf('ReviewReportDecided', (trx) => enqueueDecision(trx, ID, decision))).toBeNull();
});
