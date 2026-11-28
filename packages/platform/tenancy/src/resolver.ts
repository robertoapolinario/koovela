import { Kysely, MysqlDialect, type Dialect } from 'kysely';
import { createPool } from 'mysql2';
import { domainDbCredentials, loadKeys } from '@koovela/platform-config';
import { requireTenant } from './context.ts';
import { schemaNameFor } from './schema-name.ts';

/** Espaços globais (REQ-TEN-005; research R1). Compartilhados por prefixo de tabela (data-model §1). */
export const GLOBAL_SPACES = ['koovela_identity', 'koovela_platform', 'koovela_projections'] as const;
export type GlobalSpace = (typeof GLOBAL_SPACES)[number];

export interface TenancyDbOptions {
  /** Domínio dono das tabelas acessadas (CONST 4.4). Define a credencial `MYSQL_USER_<DOMÍNIO>`. */
  readonly domain: string;
  readonly host?: string;
  readonly port?: number;
  readonly poolSize?: number;
  /** Só para testes: substitui o dialeto MySQL. */
  readonly dialect?: () => Dialect;
}

export interface TenancyDb<DB> {
  /** Conexão do domínio no schema do tenant do contexto. Sem tenant, `tenancy.context_missing`. */
  forTenant(): Kysely<DB>;
  /** Conexão do domínio num espaço global. */
  global(space: GlobalSpace): Kysely<DB>;
  destroy(): Promise<void>;
}

/**
 * Única porta do código de domínio para o banco (REQ-TEN-040; research R6): um pool por domínio,
 * com a credencial própria (REQ-TEN-004), e o schema aplicado só aqui, por `withSchema`.
 * O pool não tem banco padrão, então nenhuma consulta cai num tenant por omissão (REQ-TEN-041).
 */
export function createTenancyDb<DB>(options: TenancyDbOptions): TenancyDb<DB> {
  const dialect =
    options.dialect?.() ??
    (() => {
      const keys = options.host ? undefined : loadKeys(['MYSQL_HOST', 'MYSQL_PORT']);
      const host = options.host ?? (keys?.MYSQL_HOST as string);
      const port = options.port ?? keys?.MYSQL_PORT ?? 3306;
      const { user, password } = domainDbCredentials(options.domain);
      return new MysqlDialect({
        pool: createPool({
          host,
          port,
          user,
          password,
          timezone: 'Z',
          connectionLimit: options.poolSize ?? 10,
          multipleStatements: false,
        }),
      });
    })();
  const base = new Kysely<DB>({ dialect });
  return {
    forTenant: () => base.withSchema(schemaNameFor(requireTenant())),
    global: (space) => {
      if (!(GLOBAL_SPACES as readonly string[]).includes(space)) throw new Error(`espaço global desconhecido: ${String(space)}`);
      return base.withSchema(space);
    },
    destroy: () => base.destroy(),
  };
}
