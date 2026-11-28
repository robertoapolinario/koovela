import { sql, type Kysely } from 'kysely';

/**
 * Sonda de compatibilidade do domínio de teste `catalog` (spec 002, T041): o que o código da versão
 * atual faz no banco. Roda contra o schema na versão anterior (N-1) e tem que funcionar: coluna
 * nova (`note`, v2) é opcional para o código até a `contract` (REQ-TEN-036).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function probe(db: Kysely<any>): Promise<void> {
  const cat = Buffer.alloc(16, 0xa1);
  await sql`INSERT INTO catalog_category (id, name) VALUES (${cat}, 'sonda')`.execute(db);
  await sql`INSERT INTO catalog_service (id, category_id, price_cents) VALUES (${Buffer.alloc(16, 0xa2)}, ${cat}, 900)`.execute(db);
  await sql`SELECT id, category_id, price_cents FROM catalog_service WHERE category_id = ${cat}`.execute(db);
}
