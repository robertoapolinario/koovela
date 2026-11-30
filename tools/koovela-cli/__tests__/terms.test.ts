import { describe, expect, it } from 'vitest';
import { termsCommand } from '../src/commands/terms.ts';
import { fakeEventCommand } from '../src/commands/fake-event.ts';

// T016/T027 — CLI: termos com o SHA-256 do arquivo; eventos simulados só dos tipos de 006 e 007.
describe('CLI da spec 005', () => {
  it('terms publish manda o hash do arquivo, nunca o conteúdo', async () => {
    const sent: unknown[] = [];
    const code = await termsCommand(['publish', '--version', '2', '--url', 'https://koovela.com/termos/2', '--file', 'termos.md'], async (r) => (sent.push(r), undefined as never), () => Buffer.from('texto dos termos'));
    expect(code).toBe(0);
    expect(sent[0]).toMatchObject({ path: '/v1/internal/tenancy/terms-documents', body: { document_type: 'terms', version: '2', sha256: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    expect(JSON.stringify(sent[0])).not.toContain('texto dos termos');
  });

  it('fake-event recusa tipo fora de 006 e 007', async () => {
    expect(await fakeEventCommand(['outro.v1', '--tenant', 'a', '--business', 'b'], async () => undefined as never)).toBe(2);
    const sent: unknown[] = [];
    expect(await fakeEventCommand(['catalog.service.published.v1', '--tenant', 't', '--business', 'b'], async (r) => (sent.push(r), { event_id: 'e' } as never))).toBe(0);
    expect(sent[0]).toMatchObject({ body: { event_type: 'catalog.service.published.v1', data: { business_id: 'b', item_kind: 'service' } } });
  });
});
