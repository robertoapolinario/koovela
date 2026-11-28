import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '@koovela/platform-logger';
import { createEnvelope, enqueue } from '@koovela/platform-outbox';
import { currentContext } from '@koovela/platform-tenant-context';
import { runWithTenant, TENANT_HEADER } from './context.ts';
import { amqpHeaders, lockKey, objectKey, redisKey } from './prefixes.ts';

// T008 — REQ-TEN-043: o tenant entra sozinho em cache, lock, fila, storage e log.
const A = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f';
const CORR = '0190f0a1-0000-7000-8000-000000000001';

describe('prefixos de tenant', () => {
  it('chave de cache t:{tenant_id}:…', async () => {
    expect(await runWithTenant(A, async () => redisKey('state'))).toBe(`t:${A}:state`);
    expect(await runWithTenant(A, async () => redisKey('slots', '2026-11-27'))).toBe(`t:${A}:slots:2026-11-27`);
  });

  it('chave de lock com o tenant e no máximo 64 caracteres (GET_LOCK)', async () => {
    const k = await runWithTenant(A, async () => lockKey('agenda', 'x'));
    expect(k).toBe(`t:${A}:agenda:x`);
    await expect(runWithTenant(A, async () => lockKey('x'.repeat(40)))).rejects.toThrow(/64/);
  });

  it('cabeçalho AMQP e chave de objeto', async () => {
    expect(await runWithTenant(A, async () => amqpHeaders())).toEqual({ [TENANT_HEADER]: A });
    expect(await runWithTenant(A, async () => objectKey('exports', 'a.zip'))).toBe(`tenants/${A}/exports/a.zip`);
  });

  it('sem contexto, os helpers recusam (nunca há tenant padrão)', () => {
    for (const f of [() => redisKey('x'), () => lockKey('x'), () => amqpHeaders(), () => objectKey('x')]) {
      expect(f).toThrow(expect.objectContaining({ code: 'tenancy.context_missing' }));
    }
  });

  it('recusa parte vazia ou com separador', async () => {
    await expect(runWithTenant(A, async () => redisKey(''))).rejects.toThrow(/parte/);
    await expect(runWithTenant(A, async () => objectKey('../x'))).rejects.toThrow(/parte/);
  });

  it('o logger leva o tenant_id do contexto', async () => {
    const lines: string[] = [];
    const destination = new Writable({ write: (c: Buffer, _e, cb) => (lines.push(c.toString()), cb()) });
    const log = createLogger({ service: 't', destination, context: currentContext });
    await runWithTenant(A, async () => log.info('oi'));
    expect(JSON.parse(lines[0] as string)).toMatchObject({ tenant_id: A });
  });

  it('o envelope e o publicador da outbox levam o tenant sozinhos', async () => {
    const env = await runWithTenant(A, async () =>
      createEnvelope({ event_type: 'tenancy.tenant.provisioned.v1', data: {}, correlation_id: CORR, actor: { type: 'system', id: 'tenancy' } }),
    );
    expect(env.tenant_id).toBe(A);
    const rows: Record<string, unknown>[] = [];
    const trx = { insertInto: () => ({ values: (v: Record<string, unknown>) => ({ execute: async () => void rows.push(v) }) }) };
    await enqueue(trx as never, 'tenancy', 'tenancy.events', env);
    expect(JSON.parse(rows[0]?.headers as string)).toEqual({ [TENANT_HEADER]: A });
  });
});
