import type { FastifyPluginAsync } from 'fastify';
import { Kysely, MysqlDialect, sql, type KyselyPlugin } from 'kysely';
import { createPool } from 'mysql2';
import { domainDbCredentials, mysqlSslOptions } from '@koovela/platform-config';
import type { Envelope, Publisher, Topology } from '@koovela/platform-outbox';

/**
 * Contrato entre um domínio (services/*) e os processos implantáveis (D44).
 * `core` registra `plugin`; `workers` roda o relay da outbox e os `consumers`.
 */
export interface DomainModule {
  readonly name: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly plugin?: FastifyPluginAsync<{ db: Kysely<any> }>;
  readonly hasOutbox: boolean;
  /**
   * Banco padrão da conexão do domínio. Padrão `koovela_<domínio>` (001). O `tenancy` usa o espaço
   * compartilhado `koovela_platform`, onde ficam as tabelas `tenancy_*` (spec 002, research R1).
   */
  readonly database?: string | null;
  readonly consumers?: readonly {
    readonly topology: Topology;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    readonly handle: (db: Kysely<any>, env: Envelope) => Promise<unknown>;
  }[];
  /**
   * Tarefas periódicas do `workers` (spec 002, T078/T081). Cada uma roda a cada `everyMs`, com a
   * trava `GET_LOCK('koovela:job:<domínio>:<nome>')`: com vários `workers`, só um executa por vez.
   */
  readonly jobs?: readonly DomainJob[];
  /**
   * Relay extra do `workers`, além do outbox do banco padrão (spec 005, research R14): o `tenancy`
   * publica o outbox de cada schema de tenant. Devolve quantos eventos publicou na rodada.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly extraRelay?: (db: Kysely<any>, publisher: Publisher) => Promise<number>;
  /** Plugins do Kysely na conexão do domínio (ex.: guarda de PII em repouso do `identity`). */
  readonly dbPlugins?: readonly KyselyPlugin[];
}

export interface DomainJob {
  readonly name: string;
  readonly everyMs: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly run: (db: Kysely<any>) => Promise<unknown>;
}

/** Roda uma tarefa periódica com a trava do banco; sem a trava (outro `workers` rodando), pula. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function runJobOnce(db: Kysely<any>, domain: string, job: DomainJob): Promise<'ran' | 'skipped'> {
  const name = `koovela:job:${domain}:${job.name}`;
  return db.connection().execute(async (c) => {
    const got = await sql<{ got: number | null }>`SELECT GET_LOCK(${name}, 0) AS got`.execute(c);
    if (Number(got.rows[0]?.got) !== 1) return 'skipped';
    try {
      await job.run(db);
      return 'ran';
    } finally {
      await sql`SELECT RELEASE_LOCK(${name})`.execute(c);
    }
  });
}

/** Conexão do domínio com a credencial própria e o schema `koovela_<domínio>` (REQ-FND-028). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function domainDb(domain: string, host: string, port: number, database: string | null = `koovela_${domain}`, plugins: readonly KyselyPlugin[] = []): Kysely<any> {
  const { user, password } = domainDbCredentials(domain);
  return new Kysely({
    dialect: new MysqlDialect({
      pool: createPool({ host, port, user, password, ...(database ? { database } : {}), timezone: 'Z', connectionLimit: 5, ...mysqlSslOptions() }),
    }),
    plugins: [...plugins],
  });
}

export async function selectDomains(registry: Readonly<Record<string, () => Promise<DomainModule>>>, names: readonly string[]): Promise<DomainModule[]> {
  const unknown = names.filter((n) => !(n in registry));
  if (unknown.length > 0) throw new Error(`domínios desconhecidos em KOOVELA_DOMAINS: ${unknown.join(', ')}`);
  return Promise.all(names.map((n) => (registry[n] as () => Promise<DomainModule>)()));
}
