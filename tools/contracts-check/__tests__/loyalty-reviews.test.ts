import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkLoyaltyReviews, loyaltyFiles } from '../src/loyalty-reviews.ts';

/** T014 (spec 016, REQ-AVA-042): avaliar nunca rende ponto. */
let root: string | undefined;
afterEach(() => root && rmSync(root, { recursive: true, force: true }));

describe('loyalty-reviews', () => {
  it.each(["bus.on('engagement.review.submitted.v1', award)", "routingKey: 'engagement.*'", "routingKey: 'engagement.#'", 'name: engagement.review_request.due.v1'])('recusa %s', (line) => {
    expect(checkLoyaltyReviews(new Map([['services/loyalty/src/a.ts', `// ok\n${line}`]]))).toEqual(['services/loyalty/src/a.ts:2']);
  });

  it('aceita os eventos que a fidelidade pode usar', () => {
    expect(checkLoyaltyReviews(new Map([['services/loyalty/src/a.ts', "bus.on('scheduling.appointment.completed.v1', award)"]]))).toEqual([]);
  });

  it('lê o código e o contrato da fidelidade, e só eles', () => {
    root = mkdtempSync(join(tmpdir(), 'loyalty-'));
    for (const [f, text] of [
      ['services/loyalty/src/events/points.ts', "'engagement.review.published.v1'"],
      ['services/loyalty/node_modules/x/i.ts', "'engagement.review.published.v1'"],
      ['services/engagement/src/events.ts', "'engagement.review.published.v1'"],
      ['packages/contracts/asyncapi/loyalty-events.asyncapi.yaml', 'name: engagement.review.edited.v1'],
      ['packages/contracts/asyncapi/reviews-events.asyncapi.yaml', 'name: engagement.review.edited.v1'],
    ] as const) {
      mkdirSync(join(root, f, '..'), { recursive: true });
      writeFileSync(join(root, f), text);
    }
    expect(checkLoyaltyReviews(loyaltyFiles(root)).sort()).toEqual(['packages/contracts/asyncapi/loyalty-events.asyncapi.yaml:1', 'services/loyalty/src/events/points.ts:1']);
  });
});
