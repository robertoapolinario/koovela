import { generateKeyPairSync } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { SignJWT } from 'jose';
import { AUDIENCE, ISSUER, verifyAccess, type AuthzContext } from '@koovela/platform-authz';
import { authorizer } from '../src/plugins/authz.ts';

/**
 * T085 — autenticação (verificação do JWT Ed25519) + autorização (rota → ação → can()) na borda, com o
 * contexto de autorização já no cache: p95 ≤ 5 ms. `node services/gateway/bench/authz.bench.ts`; sai
 * com código 1 se passar do limite. O cache do Redis é simulado em memória (o custo de rede fica de fora).
 */
const N = 5000;
const LIMIT_MS = 5;
const T = '0190f0a1-0000-7000-8000-00000000000a';
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const now = Math.floor(Date.now() / 1000);
const token = await new SignJWT({ kind: 'staff', sid: '0190f0a1-0000-7000-8000-0000000000d1', auth_time: now - 60, tid: T })
  .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
  .setSubject('0190f0a1-0000-7000-8000-0000000000c1')
  .setIssuer(ISSUER)
  .setAudience(AUDIENCE)
  .setIssuedAt(now)
  .setExpirationTime(now + 900)
  .sign(privateKey);

const cache = new Map<string, AuthzContext>([['k', { subject_id: 'p', tenant_id: T, roles: [{ role: 'owner', tenant_id: T }] }]]);
const authorize = authorizer({ context: async () => cache.get('k') as AuthzContext, record: async () => undefined });

const samples: number[] = [];
for (let i = 0; i < N + 500; i++) {
  const t0 = performance.now();
  const c = await verifyAccess(token, async () => publicKey);
  const req = { method: 'GET', url: '/v1/tenant/team', actor: { kind: c.kind, subject_id: c.sub, session_id: c.sid, tenant_id: c.tid, auth_time: c.auth_time }, headers: {}, ip: '203.0.113.1', id: 'r' };
  await authorize(req as never);
  if (i >= 500) samples.push(performance.now() - t0); // 500 de aquecimento
}
samples.sort((a, b) => a - b);
const p = (q: number) => samples[Math.min(samples.length - 1, Math.floor(q * samples.length))] as number;
console.log(`authz na borda: p50 ${p(0.5).toFixed(3)} ms · p95 ${p(0.95).toFixed(3)} ms · p99 ${p(0.99).toFixed(3)} ms (n=${N})`);
if (p(0.95) > LIMIT_MS) {
  console.error(`✖ p95 acima de ${LIMIT_MS} ms`);
  process.exit(1);
}
console.log(`✔ p95 ≤ ${LIMIT_MS} ms`);
