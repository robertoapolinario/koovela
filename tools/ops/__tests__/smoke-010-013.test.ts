import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runPspWebhook } from '../src/psp-webhook.ts';
import { runBookingExtras, SmokeSkip, type BookingExtrasContext } from '../src/smoke-steps-010-013.ts';

type Handler = (body: Record<string, unknown>) => { status?: number; body: unknown };
interface Result {
  spec: string;
  name: string;
  status: 'pass' | 'fail' | 'skip';
  detail: string;
}

const ALL_FLAGS = { 'scheduling.policy': true, 'scheduling.series': true, 'notification.enabled': true, 'payments.enabled': true };
const SECRET = 'segredo-sintetico';
const problem = (status: number, code: string) => ({ status, body: { code } });

/** API de mentira com o comportamento certo das quatro specs; cada teste troca só a rota que quer quebrar. */
async function run(opts: { flags?: Record<string, boolean>; secret?: string; withNoShow?: boolean; override?: Record<string, Handler> } = {}) {
  let n = 0;
  let deposit = false;
  const state = new Map<string, string>();
  const inbox: Record<string, unknown>[] = [];
  const payments = new Map<string, string>();
  const calls: { key: string; body: Record<string, unknown>; headers: Record<string, string>; rawBody?: string | undefined; idemKey?: string | undefined }[] = [];
  let waited = 0;
  let clock = new Date('2026-12-27T12:01:00.000Z').getTime();
  const notice = (type_code: string) => inbox.unshift({ inbox_item_id: `i-${inbox.length + 1}`, tenant_id: 't-1', type_code });

  const routes: Record<string, Handler> = {
    'PUT /v1/tenant/policy': (b) => ((deposit = Boolean(b.deposit)), { body: {} }),
    'GET /v1/public/loja/availability': () => ({ body: { days: [{ starts: [{ start: '2026-12-28T12:00:00.000Z' }] }] } }),
    'POST /v1/consumer/businesses/loja/appointments': () => ({ status: 201, body: { appointment_id: `a-${++n}` } }),
    'POST /v1/consumer/appointments/:id/confirm': () => {
      const id = `a-${n}`;
      state.set(id, deposit ? 'PENDENTE_PAGAMENTO' : 'CONFIRMADO');
      if (!deposit) notice('appointment_confirmed');
      return { body: { appointment_id: id, state: state.get(id), policy_consequences: { text: 'Cancelamento tardio: multa de 50% (ex.: R$ 50,00 em R$ 100,00).' } } };
    },
    'POST /v1/consumer/appointments/:id/cancel': () => (notice('appointment_cancelled'), { body: { state: 'CANCELADO_USUARIO' } }),
    'POST /v1/tenant/appointments/:id/no-show': () => (waited > 5 * 60_000 ? { body: { state: 'NO_SHOW' } } : problem(409, 'scheduling.no_show_too_early')),
    'POST /v1/tenant/appointments': () => ({ status: 201, body: { appointment_id: 'manual-1' } }),
    'POST /v1/consumer/appointments/:id/series': () => ({ status: 201, body: { series_id: 's-1', occurrences: [{}, {}, {}, {}] } }),
    'GET /v1/consumer/series': () => ({ body: { items: [{ series_id: 's-1' }] } }),
    'GET /v1/tenant/series': () => ({ body: { items: [{ series_id: 's-1' }] } }),
    'POST /v1/series/s-1/end': (b) => (b.fees_ack ? { body: { state: 'ended' } } : problem(409, 'series.fees_ack_required')),
    'GET /v1/consumer/inbox': () => ({ body: { items: [...inbox] } }),
    'POST /v1/tenant/payees': () => ({ status: 201, body: { state: 'under_review', psp_recipient_ref: 'rcpt-1' } }),
    'POST /v1/webhooks/psp/fake': () => ({ body: { ok: true } }),
    'POST /v1/consumer/appointments/:id/payments': (b) => {
      if (b.card_token === 'tok_refuse') return { status: 201, body: { payment_id: 'p-0', state: 'failed', amount: { amount_cents: 2000 } } };
      const idem = calls.at(-1)?.idemKey ?? '';
      payments.set(idem, payments.get(idem) ?? `p-${payments.size + 1}`);
      state.set(`a-${n}`, 'CONFIRMADO');
      return { status: 201, body: { payment_id: payments.get(idem), state: 'approved', amount: { amount_cents: 2000 } } };
    },
    'GET /v1/consumer/appointments': () => ({ body: { items: [...state].map(([appointment_id, s]) => ({ appointment_id, state: s })) } }),
    ...opts.override,
  };

  const results: Result[] = [];
  const ctx: BookingExtrasContext = {
    async req(path, init = {}) {
      const body = (init.body ?? {}) as Record<string, unknown>;
      const key = `${init.method ?? (init.body !== undefined ? 'POST' : 'GET')} ${path.split('?')[0]!.replace(/\/(a-\d+|manual-1)(?=\/)/, '/:id')}`;
      calls.push({ key, body, headers: init.headers ?? {}, rawBody: init.rawBody, idemKey: init.idemKey });
      const r = routes[key]?.(body) ?? problem(404, 'platform.not_found');
      return { status: r.status ?? 200, data: r.body };
    },
    async step(spec, name, fn) {
      try {
        results.push({ spec, name, status: 'pass', detail: await fn() });
        return true;
      } catch (e) {
        results.push({ spec, name, status: e instanceof SmokeSkip ? 'skip' : 'fail', detail: (e as Error).message });
        return false;
      }
    },
    sleep: async (ms) => {
      waited += ms;
      clock += ms;
    },
    now: () => new Date(clock),
    flags: opts.flags ?? ALL_FLAGS,
    staffToken: 'equipe',
    consumerToken: 'cliente',
    tenantId: 't-1',
    businessId: 'b-1',
    branchId: 'br-1',
    serviceId: 'srv-1',
    professionalId: 'pro-1',
    slug: 'loja',
    fromDate: '2026-12-28',
    withNoShow: opts.withNoShow ?? false,
    pspWebhookSecret: 'secret' in opts ? opts.secret : SECRET,
  };
  await runBookingExtras(ctx);
  return { results, calls, of: (spec: string, name?: string) => results.find((r) => r.spec === spec && (!name || r.name === name))! };
}

describe('ops:smoke, specs 010 a 013', () => {
  it('percorre política, série, avisos e checkout; a falta real fica como skip com o motivo', async () => {
    const { results, calls } = await run();
    expect(results.map((r) => `${r.spec} ${r.name} ${r.status}`)).toEqual([
      '010 policy-shown-and-late-cancel pass',
      '013 series-create-and-end pass',
      '011 inbox-notices pass',
      '012 checkout-deposit pass',
      '010 no-show skip',
    ]);
    const hook = calls.find((c) => c.key === 'POST /v1/webhooks/psp/fake')!;
    expect(hook.headers['x-psp-signature']).toBe(createHmac('sha256', SECRET).update(hook.rawBody!).digest('hex'));
    expect(JSON.stringify(results)).not.toContain(SECRET);
  });

  it('com a flag desligada, cada passo é skip com o motivo e nenhuma rota é chamada', async () => {
    const { results, calls } = await run({ flags: {} });
    expect(results.map((r) => r.status)).toEqual(['skip', 'skip', 'skip', 'skip', 'skip']);
    expect(results.every((r) => /flag .+ desligada/.test(r.detail))).toBe(true);
    expect(calls).toEqual([]);
  });

  it('com --with-no-show, espera a tolerância e registra a falta', async () => {
    const { of } = await run({ withNoShow: true });
    expect(of('010', 'no-show').status).toBe('pass');
  });

  it('sem o segredo do provedor simulado, o checkout é skip, nunca pass', async () => {
    const { of } = await run({ secret: undefined as never });
    expect(of('012')).toMatchObject({ status: 'skip' });
    expect(of('012').detail).toContain('SMOKE_PSP_WEBHOOK_SECRET');
  });

  it.each<[string, string, string, Handler, RegExp]>([
    ['política que não aparece para o cliente', '010', 'POST /v1/consumer/appointments/:id/confirm', () => ({ body: { appointment_id: 'a-1', state: 'CONFIRMADO', policy_consequences: { text: 'Cancelamento gratuito até o horário agendado.' } } }), /não mostra a política/],
    ['falta aceita antes da hora', '010', 'POST /v1/tenant/appointments/:id/no-show', () => ({ body: { state: 'NO_SHOW' } }), /antes da hora/],
    ['comando da série fora do gateway', '013', 'POST /v1/series/s-1/end', () => problem(404, 'platform.not_found'), /404/],
    ['aviso que não chega', '011', 'GET /v1/consumer/inbox', () => ({ body: { items: [] } }), /não chegou/],
    ['aviso só de outro cliente', '011', 'GET /v1/consumer/inbox', () => ({ body: { items: [{ inbox_item_id: String(Math.random()), tenant_id: 'outro', type_code: 'appointment_confirmed' }] } }), /não chegou/],
    ['domínio de pagamentos não carregado', '012', 'POST /v1/tenant/payees', () => problem(404, 'platform.not_found'), /404/],
    ['taxas da Koovela sem aprovação', '012', 'POST /v1/consumer/appointments/:id/payments', () => problem(503, 'payments.fee_config_missing'), /duas pessoas/],
    ['limite de cartões recusados', '012', 'POST /v1/consumer/appointments/:id/payments', () => problem(429, 'payments.card_attempts_limited'), /uma hora/],
    ['cartão recusado que passa', '012', 'POST /v1/consumer/appointments/:id/payments', () => ({ status: 201, body: { payment_id: 'p', state: 'approved', amount: { amount_cents: 2000 } } }), /recusado/],
  ])('falha com %s', async (_caso, spec, route, handler, detail) => {
    const { results } = await run({ override: { [route]: handler } });
    const failed = results.find((r) => r.spec === spec && r.status === 'fail');
    expect(failed?.detail).toMatch(detail);
  });

  it('falha quando a repetição do pagamento cobra de novo', async () => {
    let i = 0;
    const { of } = await run({
      override: { 'POST /v1/consumer/appointments/:id/payments': (b) => ({ status: 201, body: { payment_id: `p-${++i}`, state: b.card_token === 'tok_refuse' ? 'failed' : 'approved', amount: { amount_cents: 2000 } } }) },
    });
    expect(of('012')).toMatchObject({ status: 'fail', detail: expect.stringContaining('outro pagamento') });
  });

  it('provedor de pagamento indisponível é skip com o motivo', async () => {
    const { of } = await run({ override: { 'POST /v1/tenant/payees': () => problem(503, 'payments.psp_unavailable') } });
    expect(of('012')).toMatchObject({ status: 'skip', detail: expect.stringContaining('provedor') });
  });
});

describe('ops:psp-webhook', () => {
  const args = ['--event', 'payment.approved', '--tenant', 't-1', '--ref', 'pay-1'];

  it('manda o aviso assinado para o ambiente pedido', async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const f = (async (url: string, init: RequestInit) => (sent.push({ url, init }), new Response('{}'))) as unknown as typeof fetch;
    expect((await runPspWebhook(['--env', 'dev', ...args], { SMOKE_PSP_WEBHOOK_SECRET: SECRET }, f)).code).toBe(0);
    expect(sent[0]!.url).toBe('https://api-dev.koovela.com/v1/webhooks/psp/fake');
    expect(JSON.parse(String(sent[0]!.init.body))).toMatchObject({ type: 'payment.approved', payload: { tenantId: 't-1', pspPaymentRef: 'pay-1' } });
    expect((sent[0]!.init.headers as Record<string, string>)['x-psp-signature']).toBe(createHmac('sha256', SECRET).update(String(sent[0]!.init.body)).digest('hex'));
  });

  it('recusa produção, evento desconhecido e falta de segredo, sem chamar a rede', async () => {
    const f = (() => Promise.reject(new Error('não deveria chamar'))) as unknown as typeof fetch;
    const env = { SMOKE_PSP_WEBHOOK_SECRET: SECRET };
    expect((await runPspWebhook(['--env', 'production', ...args], env, f)).code).toBe(2);
    expect((await runPspWebhook(['--env', 'dev', '--event', 'toString', '--tenant', 't', '--ref', 'r'], env, f)).code).toBe(2);
    expect((await runPspWebhook(['--env', 'dev', ...args], {}, f)).code).toBe(2);
  });
});
