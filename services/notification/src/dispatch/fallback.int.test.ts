import { describe, expect, it } from 'vitest';
import { selectChannels } from '../policy/select.js';
import { DeliveryRecorder } from '../delivery/record.js';
import { handleProviderWebhook } from '../delivery/webhooks.js';

describe('Channel fallback and invalid token suspension (T017)', () => {
  it('falls back to next channel when push token is suspended, and always includes inbox (REQ-NOT-006, SC-001)', () => {
    const recorder = new DeliveryRecorder();
    handleProviderWebhook(recorder, {
      provider: 'expo',
      providerRef: 'expo-1',
      status: 'invalid_token',
      token: 'ExponentPushToken[bad]',
    });
    expect(recorder.isTokenSuspended('ExponentPushToken[bad]')).toBe(true);

    const activeTokens = ['ExponentPushToken[bad]'].filter((t) => !recorder.isTokenSuspended(t));
    const selection = selectChannels({
      group: 'essential',
      hasApp: true,
      destinations: {
        pushTokens: activeTokens,
        sms: '+5511999999999',
      },
      whatsappEnabled: false,
    });
    expect(selection.primary).toBe('sms');
    expect(selection.inbox).toBe(true);
  });

  it('keeps notification in inbox when no external channel is available (SC-001)', () => {
    const selection = selectChannels({
      group: 'essential',
      hasApp: false,
      destinations: {},
      whatsappEnabled: false,
    });
    expect(selection.primary).toBeNull();
    expect(selection.inbox).toBe(true);
  });
});
