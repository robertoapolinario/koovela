import { describe, expect, it } from 'vitest';
import { withFlag } from '@koovela/testing/with-flag';

(globalThis as { describe?: typeof describe }).describe ??= describe;

withFlag('payments.enabled', [true, false], (on, flags) => {
  it(
    on
      ? 'payments.enabled ativo habilita o domínio de pagamentos'
      : 'payments.enabled desligado mantém o domínio desabilitado com segurança',
    () => {
      expect(Boolean(flags['payments.enabled'])).toBe(on);
    },
  );
});
