import { describe, expect, it } from 'vitest';
import { toProblem } from '@koovela/platform-errors';
import { stage2Required } from './stage.ts';

// T036 — identity.stage2_required com return_to (só caminho relativo).
describe('stage2Required', () => {
  it('leva o caminho de volta no Problem Details', () => {
    const p = toProblem(stage2Required('/agendar/123?x=1'), '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e01', (k) => k);
    expect(p).toMatchObject({ code: 'identity.stage2_required', status: 403, return_to: '/agendar/123?x=1' });
  });
  it('recusa destino absoluto ou de outro host', () => {
    for (const bad of ['https://evil.example', '//evil.example', 'agendar']) {
      expect(toProblem(stage2Required(bad), '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e01', (k) => k).return_to).toBe('/');
    }
  });
});
