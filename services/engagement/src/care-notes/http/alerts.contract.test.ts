import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * T021 (spec 020 US3): valida presença das operações US3 e ações x-koovela-action
 * no contrato OpenAPI `care-records.openapi.yaml`.
 */
describe('contrato OpenAPI care-records US3 (T021)', () => {
  const doc = parse(
    readFileSync(resolve(import.meta.dirname, '../../../../../packages/contracts/openapi/care-records.openapi.yaml'), 'utf8'),
  ) as { paths: Record<string, Record<string, { operationId?: string; 'x-koovela-action'?: string }>> };

  const expected: readonly [string, string, string, string][] = [
    ['/v1/tenant/consumers/{consumer_id}/care-alerts', 'get', 'listCareAlerts', 'care_alert.read'],
    ['/v1/tenant/consumers/{consumer_id}/care-alerts', 'post', 'createCareAlert', 'care_alert.write'],
    ['/v1/tenant/care-alerts/{alert_id}', 'delete', 'deactivateCareAlert', 'care_alert.write'],
  ];

  for (const [path, method, opId, action] of expected) {
    it(`${method.toUpperCase()} ${path} → ${opId} (${action})`, () => {
      const op = doc.paths[path]?.[method];
      expect(op?.operationId).toBe(opId);
      expect(op?.['x-koovela-action']).toBe(action);
    });
  }
});
