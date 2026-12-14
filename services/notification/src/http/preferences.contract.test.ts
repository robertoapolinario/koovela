import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerPreferencesRoutes } from './preferences.ts';
import { PreferencesStore } from '../preferences/preferences.ts';
import { signUnsubscribeToken } from '../preferences/unsubscribe.ts';

describe('preferences HTTP contract (T038)', () => {
  it('supports getMyPreferences, setMyPreferences and oneClickUnsubscribe', async () => {
    const app = Fastify({ logger: false });
    const store = new PreferencesStore();
    const secret = 'test-secret';
    registerPreferencesRoutes(app, store, secret);

    const getRes = await app.inject({
      method: 'GET',
      url: '/v1/consumer/preferences',
      headers: { 'x-consumer-id': 'c-1' },
    });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json()).toHaveProperty('essential');

    const putRes = await app.inject({
      method: 'PUT',
      url: '/v1/consumer/preferences',
      headers: { 'x-consumer-id': 'c-1' },
      payload: { group: 'essential', channels: ['inbox', 'sms'] },
    });
    expect(putRes.statusCode).toBe(200);
    expect(putRes.json()).toMatchObject({ updated: true });

    const token = signUnsubscribeToken('c-1', 'promotional', secret);
    const unsubRes = await app.inject({
      method: 'POST',
      url: `/v1/unsubscribe?token=${encodeURIComponent(token)}`,
    });
    expect(unsubRes.statusCode).toBe(200);
    expect(unsubRes.json()).toMatchObject({ unsubscribed: true, group: 'promotional' });

    await app.close();
  });
});
