import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyPending, db, ensureSchema, globalMigrationsOf, loadDomainMigrations, revertMigrations, type DbAccess, type LoadedMigration } from '@koovela/migrations';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import type { EngagementGlobalDb } from '../../db.ts';
import { INITIAL_MODERATION_TERMS } from './initial-terms.ts';
import { screen } from './screening.ts';
import { currentTerms } from './terms.ts';

const SERVICES = fileURLToPath(new URL('../../../../', import.meta.url));

let mysql: StartedMySqlContainer;
let admin: DbAccess;
let root: Kysely<unknown>;
let globals: LoadedMigration[];

beforeAll(async () => {
  mysql = await startMysql();
  admin = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  root = db(admin);
  globals = globalMigrationsOf(await loadDomainMigrations(SERVICES, 'engagement'));
});

afterAll(async () => {
  await root?.destroy();
  await mysql?.stop();
});

async function resetGlobal(): Promise<Kysely<EngagementGlobalDb>> {
  await root.schema.dropSchema('koovela_platform').ifExists().execute();
  await ensureSchema(root, 'koovela_platform');
  return db(admin, 'koovela_platform') as Kysely<EngagementGlobalDb>;
}

describe('migração 0009_moderation_terms_seed (R6)', () => {
  it('preenche a versão 1 quando ela é a única e está vazia, sem criar versão 2', async () => {
    const g = await resetGlobal();
    try {
      const beforeSeed = globals.filter((m) => m.version < 9);
      const seed = globals.find((m) => m.version === 9);
      expect(seed).toBeDefined();

      await applyPending(admin, 'koovela_platform', beforeSeed);
      expect(await g.selectFrom('engagement_moderation_terms').selectAll().execute()).toMatchObject([{ version: 1, offensive: [], health: [], spike_min: 5 }]);

      await applyPending(admin, 'koovela_platform', globals);
      const rows = await g.selectFrom('engagement_moderation_terms').selectAll().orderBy('version', 'asc').execute();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ version: 1, ...INITIAL_MODERATION_TERMS });

      // Idempotente ao repetir e permite usar os termos reais na triagem.
      expect(await applyPending(admin, 'koovela_platform', globals)).toEqual([]);
      const loaded = await currentTerms(g);
      expect(screen('Atendimento com CÂNCER', loaded, false)).toBe('health_terms');
      expect(screen('Atendimento com CÂNCER', loaded, true)).toBeNull();
      expect(screen('Que OTÁRIO', loaded, true)).toBe('offensive');

      // Rollback limpa a v1 se não foi alterada, e reaplicar preenche de novo.
      await revertMigrations(admin, 'koovela_platform', [{ domain: 'engagement', version: 9 }], globals);
      expect(await g.selectFrom('engagement_moderation_terms').selectAll().execute()).toMatchObject([{ version: 1, offensive: [], health: [], spike_min: 5 }]);
      await applyPending(admin, 'koovela_platform', globals);
      expect(await g.selectFrom('engagement_moderation_terms').selectAll().execute()).toMatchObject([{ version: 1, ...INITIAL_MODERATION_TERMS }]);
    } finally {
      await g.destroy();
    }
  });

  it('não sobrescreve a versão 1 se ela já estiver preenchida', async () => {
    const g = await resetGlobal();
    try {
      await applyPending(admin, 'koovela_platform', globals.filter((m) => m.version < 9));
      await g.updateTable('engagement_moderation_terms').set({ offensive: JSON.stringify(['custom']) }).where('version', '=', 1).execute();

      await applyPending(admin, 'koovela_platform', globals);
      const rows = await g.selectFrom('engagement_moderation_terms').selectAll().execute();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ version: 1, offensive: ['custom'], health: [] });
    } finally {
      await g.destroy();
    }
  });

  it('não altera a versão 1 nem cria versão 2 se já existir versão 2', async () => {
    const g = await resetGlobal();
    try {
      await applyPending(admin, 'koovela_platform', globals.filter((m) => m.version < 9));
      await g.insertInto('engagement_moderation_terms').values({ version: 2, offensive: JSON.stringify(['teste']), health: JSON.stringify([]), spike_min: 5 }).execute();

      await applyPending(admin, 'koovela_platform', globals);
      const rows = await g.selectFrom('engagement_moderation_terms').selectAll().orderBy('version', 'asc').execute();
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({ version: 1, offensive: [], health: [] });
      expect(rows[1]).toMatchObject({ version: 2, offensive: ['teste'], health: [] });
    } finally {
      await g.destroy();
    }
  });
});
