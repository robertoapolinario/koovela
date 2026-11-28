import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { Kysely } from 'kysely';
import { applyPending, applyTableGrants, db, ensureDomainUser, ensureSchema, loadDomainMigrations, type DbAccess } from '@koovela/migrations';
import { hmacKeys, piiGuardPlugin } from '@koovela/platform-crypto';
import { createTenancyDb } from '@koovela/platform-tenancy';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { openIdentityCrypto, type IdentityCrypto } from '../crypto.ts';
import { PII_COLUMNS, type IdentityDb } from '../db.ts';
import type { RevocationList } from '../sessions/revoke.ts';
import { signingKeyFrom, type SigningKey } from '../sessions/tokens.ts';
import { generateKeyPairSync } from 'node:crypto';

/**
 * Ambiente de integração do `identity` (REQ-TEN-061): MySQL real, `koovela_identity` aplicado pelo
 * executor da 002, credencial própria `svc_identity` com grants por tabela, a conexão com o guarda
 * de PII em repouso, a cifra por campo e uma lista de revogação em memória (o papel do Redis).
 */
const SERVICES = fileURLToPath(new URL('../../../', import.meta.url));

export interface IdentityEnv {
  readonly mysql: StartedMySqlContainer;
  readonly admin: DbAccess;
  readonly root: Kysely<unknown>;
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
  readonly key: SigningKey;
  readonly revoked: RevocationList & { readonly keys: Set<string> };
  stop(): Promise<void>;
}

export function memoryRevocationList(): RevocationList & { readonly keys: Set<string> } {
  const keys = new Set<string>();
  return { keys, set: async (k) => void keys.add(k), exists: async (k) => (keys.has(k) ? 1 : 0) };
}

export function testSigningKey(kid = 'test'): SigningKey {
  const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  return signingKeyFrom(Buffer.from(pem).toString('base64'), kid);
}

export async function startIdentity(): Promise<IdentityEnv> {
  const mysql = await startMysql();
  const admin = { host: mysql.getHost(), port: mysql.getPort(), user: 'root', password: 'test-root' };
  const root = db(admin);
  const migrations = (await loadDomainMigrations(SERVICES, 'identity')).filter((m) => m.space === 'koovela_identity');
  await ensureSchema(root, 'koovela_identity');
  await applyPending(admin, 'koovela_identity', migrations);
  await ensureDomainUser(root, 'identity', 'svc_identity', 'pi');
  await applyTableGrants(root, 'koovela_identity', { domains: ['identity'], appendOnly: new Set(migrations.flatMap((m) => m.appendOnly)) });
  process.env.MYSQL_USER_IDENTITY = 'svc_identity';
  process.env.MYSQL_PASSWORD_IDENTITY = 'pi';
  const tdb = createTenancyDb<IdentityDb>({ domain: 'identity', host: admin.host, port: admin.port, plugins: [piiGuardPlugin(PII_COLUMNS)] });
  const idb = tdb.global('koovela_identity');
  const crypto = await openIdentityCrypto(idb, randomBytes(32), hmacKeys({ phone: randomBytes(32), email: randomBytes(32), cpf: randomBytes(32), otp: randomBytes(32) }));
  return {
    mysql,
    admin,
    root,
    db: idb,
    crypto,
    key: testSigningKey(),
    revoked: memoryRevocationList(),
    async stop() {
      await tdb.destroy();
      await root.destroy();
      await mysql.stop();
    },
  };
}
