import { describe, expect, it } from 'vitest';
import { check, type FlagDef } from '../src/check.ts';

// T056 — chave no código e fora do cadastro falha; cadastro sem uso avisa; release vencida há mais de
// 30 dias falha quando o PR toca o código dela; release sem withFlag(..., [true, false]) falha (REQ-FLG-013/014, SC-007).
const defs: Record<string, FlagDef> = {
  'platform.example_banner': { type: 'release', remove_by: '2027-03-31' },
  'old.release': { type: 'release', remove_by: '2026-09-01' },
  'payments.checkout_kill': { type: 'kill_switch' },
};
const files = (extra: Record<string, string> = {}) =>
  new Map(
    Object.entries({
      'apps/web/Banner.tsx': "useFlag('platform.example_banner')",
      'apps/web/Banner.test.tsx': "withFlag('platform.example_banner', [true, false], () => {})",
      'services/x/old.ts': "flags.isEnabled('old.release')",
      'services/x/old.test.ts': "withFlag('old.release', [false, true], () => {})",
      ...extra,
    }),
  );
const today = new Date('2026-11-29T12:00:00Z');

describe('flags-check', () => {
  it('código e cadastro em dia: só o aviso da flag sem uso', () => {
    const out = check(defs, { files: files(), changed: new Set() }, today);
    expect(out).toEqual([{ level: 'warning', rule: 'unused_flag', flag: 'payments.checkout_kill', detail: expect.any(String) }]);
  });

  it('chave usada e ausente do cadastro falha (também no contrato de UI)', () => {
    const out = check(defs, { files: files({ 'apps/x/y.tsx': "useFlag('nova.flag')", 'packages/contracts/ui/nav.json': '{ "flag": "outra.flag" }' }), changed: new Set() }, today);
    expect(out.filter((f) => f.rule === 'unknown_flag').map((f) => f.flag).sort()).toEqual(['nova.flag', 'outra.flag']);
  });

  it('release vencida há mais de 30 dias: falha só quando o PR toca o código dela', () => {
    expect(check(defs, { files: files(), changed: new Set(['apps/web/Banner.tsx']) }, today).some((f) => f.rule === 'expired_flag_touched')).toBe(false);
    const out = check(defs, { files: files(), changed: new Set(['services/x/old.ts']) }, today);
    expect(out.find((f) => f.rule === 'expired_flag_touched')).toMatchObject({ level: 'error', flag: 'old.release' });
    // Vencida há menos de 30 dias ainda não bloqueia.
    expect(check(defs, { files: files(), changed: new Set(['services/x/old.ts']) }, new Date('2026-09-20T00:00:00Z')).some((f) => f.rule === 'expired_flag_touched')).toBe(false);
  });

  it('release sem teste ligado e desligado falha', () => {
    const f = files({ 'apps/web/Banner.test.tsx': "withFlag('platform.example_banner', [true], () => {})" });
    expect(check(defs, { files: f, changed: new Set() }, today).find((x) => x.rule === 'release_without_test')).toMatchObject({ flag: 'platform.example_banner' });
  });
});
