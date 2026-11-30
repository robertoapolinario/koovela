import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { Kysely, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyPending, db, loadDomainMigrations } from '@koovela/migrations';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { TENANT_STATES, type TenancyDb, type TenantState } from '../db.ts';
import { ALLOWED_TRANSITIONS, canTransition, createTenant, eventTypeFor, transition } from './state-machine.ts';

/**
 * T059 — propriedade da máquina de estados (REQ-TEN-011/012; data-model.md §3), contra MySQL real:
 * sequências aleatórias de comandos só produzem as transições permitidas; cada transição aplicada
 * gera exatamente uma linha em `tenant_state_transition` e um evento na outbox, na mesma transação;
 * cada recusada (`tenancy.transition_not_allowed`) não gera nenhuma das duas e não muda o estado.
 * Nome `.property.int.test.ts`: precisa do banco, então roda na suíte de integração (`pnpm test:property`).
 */
const SERVICES = fileURLToPath(new URL('../../../', import.meta.url));
const ALLOWED = new Set(Object.entries(ALLOWED_TRANSITIONS).flatMap(([from, tos]) => tos.map((to) => `${from}→${to}`)));
const sre = { type: 'sre' as const, id: 'prop' };

let mysql: StartedMySqlContainer;
let k: Kysely<TenancyDb>;
beforeAll(async () => {
  mysql = await startMysql();
  const admin = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  await sql`CREATE DATABASE koovela_platform`.execute(db(admin));
  await applyPending(admin, 'koovela_platform', (await loadDomainMigrations(SERVICES, 'tenancy')).filter((m) => m.space === 'koovela_platform'));
  k = db(admin, 'koovela_platform', 8) as Kysely<TenancyDb>;
});
afterAll(async () => {
  await k?.destroy();
  await mysql?.stop();
});

const count = async (table: 'tenancy_tenant_state_transition' | 'tenancy_outbox', tenant: Buffer) =>
  table === 'tenancy_outbox'
    ? Number((await sql<{ n: number }>`SELECT COUNT(*) AS n FROM tenancy_outbox WHERE JSON_UNQUOTE(JSON_EXTRACT(payload, '$.tenant_id')) = ${tenantUuid(tenant)}`.execute(k)).rows[0]?.n)
    : Number((await k.selectFrom(table).select(k.fn.countAll<number>().as('n')).where('tenant_id', '=', tenant).executeTakeFirstOrThrow()).n);
const tenantUuid = (b: Buffer) => b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');

describe('máquina de estados (propriedade)', () => {
  it('a tabela fecha nos estados do data-model e o evento existe para cada destino', () => {
    for (const [from, tos] of Object.entries(ALLOWED_TRANSITIONS)) {
      expect(TENANT_STATES).toContain(from);
      for (const to of tos) expect(eventTypeFor(from as TenantState, to)).toMatch(/^tenancy\.tenant\.[a-z_]+\.v1$/);
    }
    expect([...ALLOWED].sort()).toEqual(
      ['provisioning→active', 'provisioning→provisioning_failed', 'provisioning_failed→provisioning', 'active→migration_pending', 'migration_pending→active', 'active→suspended', 'migration_pending→suspended', 'suspended→active', 'suspended→archived', 'archived→suspended'].sort(),
    );
  });

  it('sequências aleatórias: só transições permitidas, cada uma com uma linha e um evento', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.constantFrom(...TENANT_STATES), { minLength: 1, maxLength: 14 }), async (targets) => {
        const tenantId = newId();
        const bin = uuidToBin(tenantId);
        await createTenant(k, { tenantId, actor: sre, reason: 'propriedade', correlationId: newId(), synthetic: true });
        let state: TenantState = 'provisioning';
        let applied = 1; // a criação (— → provisioning)
        for (const to of targets) {
          const ok = canTransition(state, to);
          try {
            await transition(k, {
              tenantId,
              to,
              actor: sre,
              reason: `para ${to}`,
              correlationId: newId(),
              ...(to === 'migration_pending' ? { migrationFailure: { run_id: newId(), domain: 'catalog', version: 2, error_code: 'x' } } : {}),
            });
            expect(ok, `${state}→${to} aceita, mas não está na tabela`).toBe(true);
            state = to;
            applied++;
          } catch (e) {
            expect(e instanceof AppError && e.code === 'tenancy.transition_not_allowed', `${state}→${to}: ${String(e)}`).toBe(true);
            expect(ok, `${state}→${to} recusada, mas está na tabela`).toBe(false);
          }
          const row = await k.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', bin).executeTakeFirstOrThrow();
          expect(row.state).toBe(state);
        }
        expect(await count('tenancy_tenant_state_transition', bin)).toBe(applied);
        expect(await count('tenancy_outbox', bin)).toBe(applied);
        const path = await k.selectFrom('tenancy_tenant_state_transition').select(['from_state', 'to_state']).where('tenant_id', '=', bin).orderBy('occurred_at').orderBy('transition_id').execute();
        for (const p of path.slice(1)) expect(ALLOWED.has(`${p.from_state}→${p.to_state}`)).toBe(true);
      }),
      { numRuns: 60 },
    );
  });
});
