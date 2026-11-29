import { RuleTester } from 'eslint';
import tseslint from 'typescript-eslint';
import { afterAll, describe, it } from 'vitest';
import noRawDbConnection from '../no-raw-db-connection.js';
import noSchemaLiteral from '../no-schema-literal.js';
import noUnprefixedCache from '../no-unprefixed-cache.js';

// T009 — REQ-TEN-040 (conexão só pelo resolvedor) e REQ-TEN-043 (tenant em cache e fila).
RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({ languageOptions: { parser: tseslint.parser } });
const domain = '/repo/services/catalog/src/a.ts';
const platform = '/repo/packages/platform/tenancy/src/resolver.ts';

tester.run('no-raw-db-connection', noRawDbConnection, {
  valid: [
    { code: "import type { Kysely } from 'kysely'; type D = Kysely<unknown>;", filename: domain },
    { code: "import { sql } from 'kysely'; const q = sql`select 1`;", filename: domain },
    { code: "import { createPool } from 'mysql2'; import { MysqlDialect, Kysely } from 'kysely'; new Kysely({ dialect: new MysqlDialect({ pool: createPool({}) }) });", filename: platform },
  ],
  invalid: [
    { code: "import { createPool } from 'mysql2';", filename: domain, errors: [{ messageId: 'rawDriver' }] },
    { code: "import mysql from 'mysql2/promise';", filename: domain, errors: [{ messageId: 'rawDriver' }] },
    { code: "import { MysqlDialect } from 'kysely';", filename: domain, errors: [{ messageId: 'rawDialect' }] },
    { code: "import { Kysely } from 'kysely'; const db = new Kysely({} as never);", filename: domain, errors: [{ messageId: 'rawKysely' }] },
  ],
});

tester.run('no-schema-literal', noSchemaLiteral, {
  valid: [
    { code: "db.forTenant().selectFrom('catalog_service').selectAll();", filename: domain },
    { code: "sql.raw('select 1');", filename: domain },
    { code: "db.withSchema('t_0190f0a12b3c7d4e8f506a7b8c9d0e1f');", filename: platform },
  ],
  invalid: [
    { code: "db.withSchema('t_0190f0a12b3c7d4e8f506a7b8c9d0e1f');", filename: domain, errors: [{ messageId: 'withSchema' }] },
    { code: 'db.withSchema(name);', filename: domain, errors: [{ messageId: 'withSchema' }] },
    { code: "sql.raw('select * from t_0190f0a12b3c7d4e8f506a7b8c9d0e1f.catalog_service');", filename: domain, errors: [{ messageId: 'schemaInSql' }] },
    { code: "sql.raw('select * from koovela_platform.tenancy_tenant');", filename: domain, errors: [{ messageId: 'schemaInSql' }] },
    { code: "sql.table('koovela_identity.identity_person');", filename: domain, errors: [{ messageId: 'schemaInSql' }] },
  ],
});

tester.run('no-unprefixed-cache', noUnprefixedCache, {
  valid: [
    { code: "redis.get(redisKey('state'));", filename: domain },
    { code: "this.redis.set(redisKey('slots', day), v, 'EX', 30);", filename: domain },
    { code: "map.get('x');", filename: domain },
    { code: "redis.get('t:x:state'); channel.publish('ex', 'rk', body);", filename: platform },
  ],
  invalid: [
    { code: "redis.get('state');", filename: domain, errors: [{ messageId: 'rawKey' }] },
    { code: 'this.redis.del(`slots:${day}`);', filename: domain, errors: [{ messageId: 'rawKey' }] },
    { code: "channel.publish('ex', 'rk', body);", filename: domain, errors: [{ messageId: 'rawPublish' }] },
    { code: "ch.sendToQueue('q', body);", filename: domain, errors: [{ messageId: 'rawPublish' }] },
  ],
});
