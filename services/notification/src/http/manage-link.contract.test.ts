import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { registerManageLinkRoutes } from './manage-link.ts';
import { ManageLinkStore } from '../manage-link/manage-link.ts';

describe('manage-link HTTP contract (T025)', () => {
  it('supports getManagedAppointment, confirmAttendance and manageWithOtp', async () => {
    const app = Fastify({ logger: false });
    const store = new ManageLinkStore();
    const { token } = store.issue('apt-1', 'c-1', new Date(Date.now() + 60 * 60 * 1000));
    registerManageLinkRoutes(app, store);

    const getRes = await app.inject({ method: 'GET', url: `/v1/a/${token}` });
    expect(getRes.statusCode).toBe(200);
    expect(getRes.json()).toMatchObject({ appointmentId: 'apt-1' });

    const confirmRes = await app.inject({ method: 'POST', url: `/v1/a/${token}/confirm` });
    expect(confirmRes.statusCode).toBe(200);
    expect(confirmRes.json()).toMatchObject({ confirmed: true, appointmentId: 'apt-1' });

    const otpRes = await app.inject({
      method: 'POST',
      url: `/v1/a/${token}/manage`,
      payload: { action: 'cancel', otpVerified: true },
    });
    expect(otpRes.statusCode).toBe(200);
    expect(otpRes.json()).toMatchObject({ ok: true, action: 'cancel' });

    await app.close();
  });
});
