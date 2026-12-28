import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { withFlag } from '@koovela/testing/with-flag';
import { recordsApp, recordsPorts, teamHeaders } from '../__tests__/records-env.ts';
import type { EngagementSpaces } from '../tenant-db.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

// T042: com `engagement.care_notes` desligada, base, ficha, preferências e exportação não existem nem tocam no banco.
const reached = new Error('banco alcançado');
const spaces = { global: new Proxy({}, { get: () => () => { throw reached; } }), tenant: () => { throw reached; }, destroy: async () => undefined } as unknown as EngagementSpaces;

withFlag('engagement.care_notes', [true, false], (on, flags) => {
  it(on ? 'ligada, as rotas de clientes chegam ao banco' : 'desligada, as rotas de clientes respondem 404 sem tocar no banco', async () => {
    const tenantId = newId();
    const app = await recordsApp(spaces, { careNotesEnabled: () => Boolean(flags['engagement.care_notes']), ports: recordsPorts(new Map(), new Map([[tenantId, newId()]])) });
    const failures: unknown[] = [];
    app.addHook('onError', async (_req, _reply, error) => void failures.push(error));
    const id = newId();
    const headers = teamHeaders(tenantId, { role: 'owner', authTime: Math.floor(Date.now() / 1000) });
    for (const [method, path, payload] of [
      ['GET', 'consumers'],
      ['POST', 'consumers/export', {}],
      ['GET', `consumers/${id}/record`],
      ['PUT', `consumers/${id}/profile`, { preferred_name: 'Ana' }],
      ['GET', `consumers/${id}/care-alerts`],
      ['GET', `consumers/${id}/care-notes`],
    ] as const) {
      const res = await app.inject({ method, url: `/v1/tenant/${path}`, headers, ...(payload ? { payload } : {}) });
      expect(res.statusCode, path).toBe(on ? 500 : 404);
    }
    expect(failures.includes(reached)).toBe(on);
    await app.close();
  });
});
