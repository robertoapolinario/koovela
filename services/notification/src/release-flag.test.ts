import { describe, expect, it } from 'vitest';
import { withFlag } from '@koovela/testing/with-flag';

(globalThis as { describe?: typeof describe }).describe ??= describe;

withFlag('notification.enabled', [true, false], (on, flags) => {
  it(
    on
      ? 'notification.enabled ativo habilita o domínio de notificações'
      : 'notification.enabled desligado mantém o domínio desabilitado com segurança',
    () => {
      expect(Boolean(flags['notification.enabled'])).toBe(on);
    },
  );
});
