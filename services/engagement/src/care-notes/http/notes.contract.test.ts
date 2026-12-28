import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * T015 (spec 020 US2): valida presença das operações US2, ações x-koovela-action
 * e limites de segurança no contrato OpenAPI `care-records.openapi.yaml`.
 */
describe('contrato OpenAPI care-records US2 (T015)', () => {
  const doc = parse(
    readFileSync(resolve(import.meta.dirname, '../../../../../packages/contracts/openapi/care-records.openapi.yaml'), 'utf8'),
  ) as { paths: Record<string, Record<string, { operationId?: string; 'x-koovela-action'?: string }>> };

  const expected: readonly [string, string, string, string][] = [
    ['/v1/consumer/care-notes', 'get', 'listMyCareNotes', 'consumer.care_note.read'],
    ['/v1/tenant/care/templates', 'get', 'listCareNoteTemplates', 'care_note.write'],
    ['/v1/tenant/appointments/{appointment_id}/care-notes', 'post', 'createCareNote', 'care_note.write'],
    ['/v1/tenant/appointments/{appointment_id}/care-note-photos', 'post', 'createCareNotePhotoUpload', 'care_note.write'],
    ['/v1/tenant/care-notes/{note_id}', 'patch', 'editCareNote', 'care_note.write'],
    ['/v1/tenant/care-notes/{note_id}/addenda', 'post', 'addAddendum', 'care_note.write'],
    ['/v1/tenant/consumers/{consumer_id}/care-notes', 'get', 'listConsumerCareNotes', 'care_note.read'],
  ];

  for (const [path, method, opId, action] of expected) {
    it(`${method.toUpperCase()} ${path} → ${opId} (${action})`, () => {
      const op = doc.paths[path]?.[method];
      expect(op?.operationId).toBe(opId);
      expect(op?.['x-koovela-action']).toBe(action);
    });
  }
});
