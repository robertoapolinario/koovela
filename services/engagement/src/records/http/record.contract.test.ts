import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * T029 (spec 020 US5): valida rotas US5 no contrato OpenAPI `care-records.openapi.yaml`.
 */
describe('contrato OpenAPI care-records US5 (T029)', () => {
  const doc = parse(
    readFileSync(resolve(import.meta.dirname, '../../../../../packages/contracts/openapi/care-records.openapi.yaml'), 'utf8'),
  ) as { paths: Record<string, Record<string, { operationId?: string; 'x-koovela-action'?: string }>> };

  const expected: readonly [string, string, string, string][] = [
    ['/v1/tenant/consumers/{consumer_id}/record', 'get', 'getConsumerRecord', 'consumer_record.read'],
    ['/v1/tenant/consumers/{consumer_id}/profile', 'put', 'updateConsumerProfile', 'consumer_record.write'],
  ];

  for (const [path, method, opId, action] of expected) {
    it(`${method.toUpperCase()} ${path} → ${opId} (${action})`, () => {
      const op = doc.paths[path]?.[method];
      expect(op?.operationId).toBe(opId);
      expect(op?.['x-koovela-action']).toBe(action);
    });
  }
});
