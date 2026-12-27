import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '@koovela/platform-logger';
import { buildGateway } from '../app.ts';

// T030 — repasse de /v1/auth/* ao core: IP definido pelo gateway, actor do cliente descartado, tokens em cookie na web.
const WEB = 'https://koovela.localhost';
function core() {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: URL | string, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/v1/auth/otp/verify')) {
      return new Response(JSON.stringify({ session_id: 's', kind: 'consumer', access_token: 'AT', refresh_token: 'RT', expires_in: 900, refresh_expires_in: 2_592_000, access_expires_at: '2026-11-28T12:15:00.000Z' }), { status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    }
    if (String(url).includes('/v1/webhooks/')) return new Response(null, { status: 204 });
    return new Response(JSON.stringify({ challenge_id: 'c', resend_after_seconds: 60 }), { status: 202, headers: { 'content-type': 'application/json', 'retry-after': '7' } });
  }) as typeof fetch;
  return { calls, f };
}

async function gw(f: typeof fetch) {
  return buildGateway({
    version: 't',
    corsAllowedOrigins: [WEB],
    probes: [],
    rateLimit: { max: 1000, windowSeconds: 60 },
    authn: { jwks: async () => ({ keys: [] }), revoked: { exists: async () => 0 } },
    core: { coreUrl: 'http://core:3000', fetch: f },
  });
}

describe('repasse ao core', () => {
  it('define o IP do cliente e descarta actor e IP vindos do cliente', async () => {
    const { calls, f } = core();
    const app = await gw(f);
    const r = await app.inject({ method: 'POST', url: '/v1/auth/otp/request', payload: { phone: '+5511900000000' }, headers: { 'cf-connecting-ip': '198.51.100.7', 'x-koovela-client-ip': '10.0.0.1', 'x-koovela-actor': 'forjado' } });
    expect(r.statusCode).toBe(202);
    expect(r.headers['retry-after']).toBe('7');
    const h = calls[0]?.init.headers as Record<string, string>;
    expect(calls[0]?.url).toBe('http://core:3000/v1/auth/otp/request');
    expect(h['x-koovela-client-ip']).toBe('198.51.100.7');
    expect(h['x-koovela-actor']).toBeUndefined();
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ phone: '+5511900000000' });
  });

  it('web: tokens da confirmação saem do corpo e vão para cookies', async () => {
    const { f } = core();
    const app = await gw(f);
    const r = await app.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id: 'c', code: '123456', surface: 'consumer_web' }, headers: { origin: WEB } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).not.toHaveProperty('access_token');
    expect(String(r.headers['set-cookie'])).toContain('kv_at=AT');
    // App (sem origem web): tokens no corpo.
    const app2 = await gw(core().f);
    expect((await app2.inject({ method: 'POST', url: '/v1/auth/otp/verify', payload: { challenge_id: 'c', code: '123456', surface: 'consumer_app' } })).json()).toHaveProperty('refresh_token', 'RT');
  });

  it('webhook: 204 e repassa o segredo e cabeçalhos condicionais (if-match / etag)', async () => {
    const { calls, f } = core();
    const app = await gw(f);
    const r = await app.inject({ method: 'POST', url: '/v1/webhooks/sms/delivery', payload: { ref: 'x', status: 'delivered' }, headers: { 'x-koovela-webhook-secret': 'segredo', 'if-match': '"2"', 'if-none-match': '"1"' } });
    expect(r.statusCode).toBe(204);
    const sent = calls[0]?.init.headers as Record<string, string>;
    expect(sent['x-koovela-webhook-secret']).toBe('segredo');
    expect(sent['if-match']).toBe('"2"');
    expect(sent['if-none-match']).toBe('"1"');
  });
});

describe('repasse autenticado', () => {
  it('rota do consumidor: ator e credencial do gateway; sem credencial, nada de ator', async () => {
    const calls: { headers: Record<string, string> }[] = [];
    const f = (async (_u: URL | string, init: RequestInit = {}) => {
      calls.push({ headers: init.headers as Record<string, string> });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const app = await buildGateway({
      version: 't',
      corsAllowedOrigins: [],
      probes: [],
      rateLimit: { max: 1000, windowSeconds: 60 },
      authn: { jwks: async () => ({ keys: [] }), revoked: { exists: async () => 0 } },
      core: { coreUrl: 'http://core:3000', fetch: f, gatewayToken: 'g'.repeat(40) },
    });
    // Anônimo: vai a credencial do gateway, mas nenhum ator (o core responde 401).
    await app.inject({ url: '/v1/consumer/me', headers: { 'x-koovela-actor': 'forjado', 'x-koovela-gateway-token': 'forjado' } });
    expect(calls[0]?.headers['x-koovela-gateway-token']).toBe('g'.repeat(40));
    expect(calls[0]?.headers['x-koovela-actor']).toBeUndefined();
  });

  it('stream SSE (text/event-stream) repassa chunks e Last-Event-ID', async () => {
    const seen: Record<string, string>[] = [];
    const f = (async (_u: URL | string, init: RequestInit = {}) => {
      seen.push(init.headers as Record<string, string>);
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('id: 1\nevent: scheduling.appointment.confirmed.v1\ndata: {"appointment_id":"a1"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
    }) as typeof fetch;
    const app = await buildGateway({
      version: 't',
      corsAllowedOrigins: [],
      probes: [],
      rateLimit: { max: 1000, windowSeconds: 60 },
      authn: { jwks: async () => ({ keys: [] }), revoked: { exists: async () => 0 } },
      core: { coreUrl: 'http://core:3000', fetch: f },
    });
    const res = await app.inject({ url: '/v1/tenant/agenda/stream', headers: { 'last-event-id': '1' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/event-stream');
    expect(seen[0]?.['last-event-id']).toBe('1');
    expect(res.body).toContain('scheduling.appointment.confirmed.v1');
  });

  it('encaminha /v1/admin/me ao core para leitura do perfil do admin no painel', async () => {
    const calls: string[] = [];
    const f = (async (u: URL | string) => {
      calls.push(String(u));
      return new Response(JSON.stringify({ account_id: 'a1', profile: 'sre' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const app = await gw(f);
    const res = await app.inject({ url: '/v1/admin/me' });
    expect(res.statusCode).toBe(200);
    expect(calls[0]).toBe('http://core:3000/v1/admin/me');
  });

  it('repassa user-agent limitado a 256 caracteres e fora dos logs do gateway', async () => {
    const seen: Record<string, string>[] = [];
    const f = (async (_u: URL | string, init: RequestInit = {}) => {
      seen.push(init.headers as Record<string, string>);
      if (seen.length === 2) throw new Error('falha simulada no core');
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;

    const lines: string[] = [];
    const destination = new Writable({
      write(chunk, _enc, cb) {
        lines.push(chunk.toString('utf8'));
        cb();
      },
    });
    const logger = createLogger({ service: 'gateway', level: 'info', destination });
    const app = await buildGateway({
      version: 't',
      corsAllowedOrigins: [],
      probes: [],
      rateLimit: { max: 1000, windowSeconds: 60 },
      logger,
      authn: { jwks: async () => ({ keys: [] }), revoked: { exists: async () => 0 } },
      core: { coreUrl: 'http://core:3000', fetch: f },
    });

    const longUa = `Mozilla/5.0 (${'x'.repeat(300)})`;
    const r1 = await app.inject({ url: '/v1/consumer/me', headers: { 'user-agent': longUa } });
    expect(r1.statusCode).toBe(200);
    expect(seen[0]?.['user-agent']).toBe(longUa.slice(0, 256));
    expect(seen[0]?.['user-agent']?.length).toBe(256);

    // Mesmo quando ocorre erro no proxy e o gateway registra em log, o User-Agent não aparece nos logs.
    const r2 = await app.inject({ url: '/v1/consumer/me', headers: { 'user-agent': 'AgenteSecretoParaLog/1.0' } });
    expect(r2.statusCode).toBe(500);
    expect(seen[1]?.['user-agent']).toBe('AgenteSecretoParaLog/1.0');

    // Sem User-Agent na entrada (vazio): não envia cabeçalho vazio/sintético.
    const r3 = await app.inject({ url: '/v1/consumer/me', headers: { 'user-agent': '' } });
    expect(r3.statusCode).toBe(200);
    expect(seen[2]?.['user-agent']).toBeUndefined();

    expect(lines.length).toBeGreaterThan(0);
    const joinedLogs = lines.join('\n');
    expect(joinedLogs).not.toContain('Mozilla/5.0');
    expect(joinedLogs).not.toContain('AgenteSecretoParaLog');
    expect(joinedLogs.toLowerCase()).not.toContain('user-agent');
  });
});
