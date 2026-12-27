import { createHmac } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSecretKey } from '@koovela/platform-config';
import { FakePaymentProvider } from '@koovela/platform-payments';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configValue } from './config.ts';
import { paymentsPlugin } from './index.ts';

// No dev os segredos existem só como arquivos; nenhuma variável de ambiente os traz (REQ-FND-081).
const SECRETS = {
  GATEWAY_SERVICE_TOKEN: 'gateway-token-sintetico-com-32-caracteres',
  PAYMENTS_SERVICE_TOKEN: 'payments-token-sintetico-com-32-caracteres',
  PSP_WEBHOOK_SECRET: 'webhook-sintetico',
} as const;
const TENANT_ID = '01900000-0000-7000-8000-000000000001';
const SRC = fileURLToPath(new URL('.', import.meta.url));

let dir: string | undefined;
afterEach(() => {
  vi.unstubAllEnvs();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function secretsOnlyInFiles(): void {
  dir = mkdtempSync(join(tmpdir(), 'payments-secrets-'));
  vi.stubEnv('KOOVELA_ENV', 'dev');
  for (const [key, value] of Object.entries(SECRETS)) {
    const file = join(dir, key.toLowerCase());
    writeFileSync(file, `${value}\n`);
    vi.stubEnv(key, undefined);
    vi.stubEnv(`${key}_FILE`, file);
  }
}

async function buildApp() {
  const app = Fastify();
  app.setErrorHandler((err, _req, reply) => {
    void reply.status((err as { status?: number }).status ?? 500).send({ code: (err as { code?: string }).code });
  });
  const onEvent = vi.fn(async () => undefined);
  await app.register(paymentsPlugin, {
    provider: new FakePaymentProvider(),
    tenantDb: () => ({}) as never,
    isPaymentsEnabled: () => true,
    isCheckoutKillActive: () => false,
    onEvent,
    webhookStore: { hasProcessed: async () => false, markProcessed: async () => undefined },
  });
  return { app, onEvent };
}

describe('segredos do pagamento vindos de arquivo', () => {
  it('aceita o webhook assinado com o segredo do arquivo', async () => {
    secretsOnlyInFiles();
    const { app, onEvent } = await buildApp();
    const body = JSON.stringify({ id: 'ev-1', type: 'payee.active', occurredAt: '2026-12-26T12:00:00.000Z', payload: {} });
    const res = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/psp/fake',
      headers: {
        'content-type': 'application/json',
        'x-psp-signature': createHmac('sha256', SECRETS.PSP_WEBHOOK_SECRET).update(body).digest('hex'),
      },
      payload: body,
    });
    await app.close();
    expect(res.statusCode).toBeLessThan(300);
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it('reconhece as credenciais do gateway e da API interna', async () => {
    secretsOnlyInFiles();
    const { app } = await buildApp();
    // 422: passou pela credencial e parou na validação da consulta.
    const internal = (token: string) =>
      app.inject({ method: 'GET', url: '/v1/internal/payments/metrics', headers: { authorization: `Bearer ${token}` } });
    expect((await internal(SECRETS.PAYMENTS_SERVICE_TOKEN)).statusCode).toBe(422);
    expect((await internal('outro')).statusCode).toBe(401);

    const actor = encodeActor({ kind: 'staff', subject_id: TENANT_ID, tenant_id: TENANT_ID, auth_time: 0, session_id: TENANT_ID });
    const viaGateway = (token: string) =>
      app.inject({
        method: 'GET',
        url: '/v1/tenant/finance/summary',
        headers: { [GATEWAY_TOKEN_HEADER]: token, [ACTOR_HEADER]: actor, [ROLES_HEADER]: 'owner', 'x-tenant-id': TENANT_ID },
      });
    expect((await viaGateway(SECRETS.GATEWAY_SERVICE_TOKEN)).statusCode).toBe(422);
    expect((await viaGateway('outro')).statusCode).toBe(401);
    await app.close();
  });

  it('sem arquivo nem variável, a chave fica ausente', () => {
    vi.stubEnv('PSP_WEBHOOK_SECRET', undefined);
    expect(configValue('PSP_WEBHOOK_SECRET')).toBeUndefined();
  });

  it('nenhum código do domínio lê segredo direto de process.env', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    const direct = files.flatMap((f) =>
      [...readFileSync(join(SRC, f), 'utf8').matchAll(/process\.env\.([A-Z0-9_]+)/g)]
        .map((m) => m[1] as string)
        .filter(isSecretKey)
        .map((key) => `${f}: ${key}`),
    );
    expect(files).toContain('index.ts');
    expect(direct).toEqual([]);
  });
});
