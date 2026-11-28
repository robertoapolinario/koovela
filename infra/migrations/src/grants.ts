import { sql, type Kysely } from 'kysely';

/**
 * Credenciais e permissões por domínio (spec 002, T020; research R3; data-model §4; REQ-TEN-004).
 * - Um role `r_<domínio>` por domínio e um usuário `svc_<domínio>` (valor de `MYSQL_USER_<DOMÍNIO>`)
 *   com esse role como padrão.
 * - Em schema compartilhado (o do tenant `t_<hex32>`, `koovela_platform`, `koovela_projections`), o
 *   DML é concedido tabela a tabela ao role do dono do prefixo; tabelas append-only só recebem
 *   `INSERT` e `SELECT`. O MySQL não aceita curinga em nome de tabela, por isso o grant é por tabela.
 * - Em schema de um domínio só (`koovela_<domínio>` da 001), o DML continua no schema inteiro.
 */
const DOMAIN = /^[a-z]+$/;
// Grant por tabela também no `koovela_identity` (dono único): as tabelas append-only do `identity`
// (ex.: `identity_privileged_action_log`) só recebem INSERT/SELECT (spec 003).
const SHARED = new Set(['koovela_platform', 'koovela_projections', 'koovela_identity']);

/**
 * Leitura concedida a outro domínio, tabela a tabela (só `SELECT`): o gateway lê a projeção de slug
 * para resolver o tenant na borda (spec 003, T061; REQ-IDN-040).
 */
export const READERS: Readonly<Record<string, readonly string[]>> = {
  tenancy_business_slug: ['gateway'],
};

export const roleFor = (domain: string): string => {
  if (!DOMAIN.test(domain)) throw new Error(`domínio inválido: ${domain}`);
  return `r_${domain}`;
};

export const isSharedSchema = (schema: string): boolean => SHARED.has(schema) || /^t_[0-9a-f]{32}$/.test(schema);

const ident = (s: string) => `\`${s.replace(/`/g, '``')}\``;
const account = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Domínio dono de uma tabela pelo prefixo; `undefined` para tabelas do executor ou sem dono. */
export function ownerOf(table: string, domains: readonly string[]): string | undefined {
  return [...domains].sort((a, b) => b.length - a.length).find((d) => table.startsWith(`${d}_`));
}

export interface TableInfo {
  readonly name: string;
  readonly appendOnly: boolean;
}

/** Comandos de grant de um schema compartilhado, em ordem (revoga o excesso das append-only). */
export function tableGrantStatements(schema: string, tables: readonly TableInfo[], domains: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of tables) {
    const owner = ownerOf(t.name, domains);
    if (!owner) continue;
    const on = `${ident(schema)}.${ident(t.name)}`;
    const role = account(roleFor(owner));
    if (t.appendOnly) {
      out.push(`REVOKE IF EXISTS UPDATE, DELETE ON ${on} FROM ${role} IGNORE UNKNOWN USER`);
      out.push(`GRANT SELECT, INSERT ON ${on} TO ${role}`);
    } else {
      out.push(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${on} TO ${role}`);
    }
    for (const reader of READERS[t.name] ?? []) out.push(`GRANT SELECT ON ${on} TO ${account(roleFor(reader))}`);
  }
  return out;
}

export async function ensureRole(admin: Kysely<unknown>, domain: string): Promise<void> {
  await sql.raw(`CREATE ROLE IF NOT EXISTS ${account(roleFor(domain))}`).execute(admin);
}

/** Cria (ou atualiza a senha de) o usuário do domínio e o liga ao role, como role padrão. */
export async function ensureDomainUser(admin: Kysely<unknown>, domain: string, user: string, password: string): Promise<void> {
  const role = account(roleFor(domain));
  await ensureRole(admin, domain);
  await sql`CREATE USER IF NOT EXISTS ${sql.lit(user)}@'%' IDENTIFIED BY ${sql.lit(password)}`.execute(admin);
  await sql`ALTER USER ${sql.lit(user)}@'%' IDENTIFIED BY ${sql.lit(password)}`.execute(admin);
  await sql.raw(`GRANT ${role} TO ${account(user)}@'%'`).execute(admin);
  await sql.raw(`SET DEFAULT ROLE ALL TO ${account(user)}@'%'`).execute(admin);
}

/** Aplica os grants por tabela de um schema compartilhado, a partir das tabelas que existem nele. */
export async function applyTableGrants(
  admin: Kysely<unknown>,
  schema: string,
  options: { readonly domains: readonly string[]; readonly appendOnly?: ReadonlySet<string> },
): Promise<string[]> {
  if (!isSharedSchema(schema)) throw new Error(`${schema} não é schema compartilhado`);
  const rows = await sql<{ name: string }>`
    SELECT TABLE_NAME AS name FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = ${schema} AND TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_NAME`.execute(admin);
  const tables = rows.rows.map((r) => ({ name: r.name, appendOnly: options.appendOnly?.has(r.name) ?? false }));
  const owners = new Set(tables.map((t) => ownerOf(t.name, options.domains)).filter((d): d is string => !!d));
  for (const d of owners) await ensureRole(admin, d);
  for (const t of tables) for (const reader of READERS[t.name] ?? []) await ensureRole(admin, reader);
  const statements = tableGrantStatements(schema, tables, options.domains);
  for (const s of statements) await sql.raw(s).execute(admin);
  return statements;
}
