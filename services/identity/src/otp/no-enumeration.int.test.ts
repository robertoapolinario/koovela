import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { verifyOtpAndSignIn } from '../consumer/stage1.ts';
import { requestOtp, type RequestOtpDeps } from './request.ts';

/**
 * T022 — sem enumeração (REQ-IDN-012, SC-002): para celular cadastrado e não cadastrado, o corpo
 * da resposta tem a mesma forma e valores (fora o `challenge_id`), e o tempo não difere de modo
 * mensurável.
 */
let env: IdentityEnv;
let deps: RequestOtpDeps;
beforeAll(async () => {
  env = await startIdentity();
  // Os limites têm teste próprio (rate-limit.int.test.ts); aqui não podem interferir na medida.
  const open = { count: async () => ({ n: 0, last: undefined }), add: async () => undefined };
  deps = { db: env.db, crypto: env.crypto, limits: { store: open, turnstile: async () => true }, minDurationMs: 120 };
});
afterAll(async () => env?.stop());

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
const sd = (xs: number[]) => Math.sqrt(mean(xs.map((x) => (x - mean(xs)) ** 2)));

describe('pedido de OTP sem enumeração', () => {
  it('mesmo corpo e tempo para celular cadastrado e não cadastrado', async () => {
    const N = 25;
    const registered = Array.from({ length: N }, (_, i) => `+5511970${String(i).padStart(6, '0')}`);
    const unknown = Array.from({ length: N }, (_, i) => `+5511980${String(i).padStart(6, '0')}`);
    // Cadastra metade de verdade (OTP completo).
    for (const [i, phone] of registered.entries()) {
      const r = await requestOtp(deps, { phone, name: 'Pessoa', ip: `203.0.113.${i}` });
      const code = await peekCode(r.challenge_id);
      await verifyOtpAndSignIn({ db: env.db, crypto: env.crypto, key: env.key }, { challengeId: r.challenge_id, code, surface: 'consumer_app' });
    }
    const timeOf = async (phone: string, ip: string) => {
      const t0 = performance.now();
      const body = await requestOtp(deps, { phone, name: 'Pessoa', ip, turnstileToken: 'ok' });
      return { ms: performance.now() - t0, body };
    };
    // Intercalados, para o ruído da máquina cair igual nos dois grupos.
    const a: number[] = [];
    const b: number[] = [];
    const shapes = new Set<string>();
    for (let i = 0; i < N; i++) {
      const x = await timeOf(registered[i] as string, `198.18.0.${i}`);
      const y = await timeOf(unknown[i] as string, `198.18.1.${i}`);
      a.push(x.ms);
      b.push(y.ms);
      for (const r of [x.body, y.body]) shapes.add(JSON.stringify({ ...r, challenge_id: typeof r.challenge_id }));
    }
    expect([...shapes]).toEqual([JSON.stringify({ challenge_id: 'string', resend_after_seconds: 60 })]);
    // Diferença das médias menor que o ruído: abaixo de 2 erros-padrão e de 10 ms.
    const diff = Math.abs(mean(a) - mean(b));
    const se = Math.sqrt(sd(a) ** 2 / N + sd(b) ** 2 / N);
    expect(Math.min(...a, ...b)).toBeGreaterThanOrEqual(119);
    expect(diff).toBeLessThan(Math.max(2 * se, 10));
  }, 120_000);
});

/** O código só sai pelo SMS; o teste lê o que foi para a fila (decifra como o worker). */
async function peekCode(challengeId: string): Promise<string> {
  const rows = await env.db.selectFrom('identity_outbox').select('payload').where('event_type', '=', 'identity.otp.send_requested.v1').execute();
  const p = rows.map((r) => (typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload) as { data: { challenge_id: string; code_ciphertext: string } }).find((x) => x.data.challenge_id === challengeId);
  return env.crypto.open('identity.otp.code', p?.data.code_ciphertext as string);
}
