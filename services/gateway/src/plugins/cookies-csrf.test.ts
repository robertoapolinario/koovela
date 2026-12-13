import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { AppError, toProblem } from '@koovela/platform-errors';
import { t } from '@koovela/i18n';
import { cookiesCsrfPlugin } from './cookies-csrf.ts';

// T019 — cookies HttpOnly/Secure/SameSite=Lax por subdomínio e CSRF double submit (REQ-IDN-033).
const WEB = 'https://app.koovela.com';

async function app() {
  const a = Fastify();
  a.setErrorHandler((err, req, reply) => {
    const e = err instanceof AppError ? err : new AppError('platform.internal_error', 500);
    void reply.status(e.status).send(toProblem(e, req.id, t, req.url));
  });
  await a.register(cookiesCsrfPlugin, { webOrigins: new Set([WEB]) });
  a.post('/v1/auth/otp/verify', async () => ({ access_token: 'AT', refresh_token: 'RT', expires_in: 900, refresh_expires_in: 2_592_000, consumer_id: 'c' }));
  a.post('/v1/auth/refresh', async (req) => ({ got: (req.body as { refresh_token?: string }).refresh_token, access_token: 'AT2', refresh_token: 'RT2', expires_in: 900 }));
  a.post('/v1/consumer/me', async () => ({ ok: true }));
  return a;
}

describe('cookies e CSRF', () => {
  it('web: tokens vão para cookies HttpOnly/Secure/SameSite=Lax e saem do corpo', async () => {
    const res = await (await app()).inject({ method: 'POST', url: '/v1/auth/otp/verify', headers: { origin: WEB } });
    expect(res.json()).toEqual({ expires_in: 900, refresh_expires_in: 2_592_000, consumer_id: 'c' });
    const cookies = res.headers['set-cookie'] as string[];
    expect(cookies[0]).toBe('kv_at=AT; Path=/; Max-Age=900; Secure; SameSite=Lax; HttpOnly');
    expect(cookies[1]).toBe('kv_rt=RT; Path=/v1/auth/refresh; Max-Age=2592000; Secure; SameSite=Lax; HttpOnly');
    expect(cookies[2]).toMatch(/^kv_csrf=[\w-]{32}; Path=\/; Max-Age=2592000; Secure; SameSite=Lax$/);
    expect(cookies.join()).not.toMatch(/Domain=/i);
  });

  it('kv_csrf no apex da API, legível pela web de outro subdomínio; tokens continuam sem Domain', async () => {
    const res = await (await app()).inject({ method: 'POST', url: '/v1/auth/otp/verify', headers: { origin: WEB, host: 'api.koovela.com' } });
    const cookies = res.headers['set-cookie'] as string[];
    expect(cookies[2]).toMatch(/; Domain=koovela\.com$/);
    expect(cookies[3]).toBe('kv_csrf=; Path=/; Max-Age=0; Secure; SameSite=Lax');
    expect(cookies.slice(0, 2).join()).not.toMatch(/Domain=/i);

    const devRes = await (await app()).inject({ method: 'POST', url: '/v1/auth/otp/verify', headers: { origin: WEB, host: 'api-dev.koovela.com' } });
    const devCookies = devRes.headers['set-cookie'] as string[];
    expect(devCookies[2]).toMatch(/; Domain=koovela\.com$/);
    expect(devCookies[3]).toBe('kv_csrf=; Path=/; Max-Age=0; Secure; SameSite=Lax');
    expect(devCookies.slice(0, 2).join()).not.toMatch(/Domain=/i);
  });

  it('app (sem origem web): tokens no corpo, sem cookie', async () => {
    const res = await (await app()).inject({ method: 'POST', url: '/v1/auth/otp/verify' });
    expect(res.json()).toMatchObject({ access_token: 'AT', refresh_token: 'RT' });
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('escrita autenticada por cookie exige X-Koovela-CSRF igual ao cookie', async () => {
    const a = await app();
    const cookies = { kv_at: 'AT', kv_csrf: 'c'.repeat(32) };
    expect((await a.inject({ method: 'POST', url: '/v1/consumer/me', cookies })).json()).toMatchObject({ code: 'identity.csrf_failed', status: 403 });
    expect((await a.inject({ method: 'POST', url: '/v1/consumer/me', cookies, headers: { 'x-koovela-csrf': 'd'.repeat(32) } })).statusCode).toBe(403);
    expect((await a.inject({ method: 'POST', url: '/v1/consumer/me', cookies, headers: { 'x-koovela-csrf': 'c'.repeat(32) } })).statusCode).toBe(200);
    // Bearer (app) não usa CSRF
    expect((await a.inject({ method: 'POST', url: '/v1/consumer/me', headers: { authorization: 'Bearer AT' } })).statusCode).toBe(200);
  });

  it('refresh da web: o token vem do cookie kv_rt (com CSRF) e volta em cookie', async () => {
    const a = await app();
    const res = await a.inject({ method: 'POST', url: '/v1/auth/refresh', headers: { origin: WEB, 'x-koovela-csrf': 'c'.repeat(32) }, cookies: { kv_rt: 'RT', kv_csrf: 'c'.repeat(32) } });
    expect(res.json()).toEqual({ got: 'RT', expires_in: 900 });
    expect((res.headers['set-cookie'] as string[])[0]).toContain('kv_at=AT2');
    expect((await a.inject({ method: 'POST', url: '/v1/auth/refresh', headers: { origin: WEB }, cookies: { kv_rt: 'RT' } })).statusCode).toBe(403);
  });
});
