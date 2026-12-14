import { describe, expect, it } from 'vitest';
import { selectChannels } from '../policy/select.ts';

describe('notification feature flags (T053)', () => {
  it('blocks whatsapp when notification.whatsapp flag is off and allows it when on', () => {
    const base = {
      group: 'essential' as const,
      hasApp: false,
      destinations: {
        email: 'user@example.com',
        emailVerified: true,
        whatsapp: '+5511999999999',
      },
      policyOrder: ['push', 'whatsapp', 'email'] as Array<'push' | 'whatsapp' | 'email'>,
    };

    const whenOff = selectChannels({ ...base, whatsappEnabled: false });
    expect(whenOff.primary).toBe('email');
    expect(whenOff.allowedChannels).not.toContain('whatsapp');

    const whenOn = selectChannels({ ...base, whatsappEnabled: true });
    expect(whenOn.primary).toBe('whatsapp');
    expect(whenOn.allowedChannels).toContain('whatsapp');
  });
});
