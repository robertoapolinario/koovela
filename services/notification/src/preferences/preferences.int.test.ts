import { describe, expect, it } from 'vitest';
import { PreferencesStore } from './preferences.js';
import { signUnsubscribeToken, verifyUnsubscribeToken } from './unsubscribe.js';

describe('Preferences and one-click unsubscribe (T039)', () => {
  it('rejects empty channels for essential notifications and keeps inbox as minimum (REQ-NOT-040)', () => {
    const store = new PreferencesStore();
    const res = store.set('c-1', 'essential', []);
    expect(res).toEqual({ ok: false, error: 'essential_requires_at_least_inbox' });

    const ok = store.set('c-1', 'essential', ['sms']);
    expect(ok).toEqual({ ok: true });
    expect(store.get('c-1', 'essential')).toContain('inbox');
  });

  it('verifies signed one-click unsubscribe token without login (REQ-NOT-041)', () => {
    const secret = 'test-secret-32-chars-minimum-12345';
    const token = signUnsubscribeToken('c-1', 'engagement', secret);
    expect(verifyUnsubscribeToken(token, secret)).toEqual({ consumerId: 'c-1', group: 'engagement' });
    expect(verifyUnsubscribeToken('invalid-token', secret)).toBeNull();
  });
});
