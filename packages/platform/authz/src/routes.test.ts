import { describe, expect, it } from 'vitest';
import { actionFor } from './routes.ts';

describe('actionFor', () => {
  it('casa caminho e método do contrato', () => {
    expect(actionFor('GET', '/v1/consumer/me')).toBe('consumer.profile.read');
    expect(actionFor('PATCH', '/v1/consumer/me?x=1')).toBe('consumer.profile.update');
    expect(actionFor('DELETE', '/v1/tenant/team/members/0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e01')).toBe('team.remove');
    expect(actionFor('GET', '/v1/auth/otp/abc/delivery')).toBe('public.otp.delivery');
  });
  it('fora do contrato → undefined', () => {
    expect(actionFor('GET', '/v1/consumer/me/extra')).toBeUndefined();
    expect(actionFor('PUT', '/v1/consumer/me')).toBeUndefined();
  });
});
