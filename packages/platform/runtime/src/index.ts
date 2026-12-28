import type { FastifyPluginAsync } from 'fastify';
import { Kysely, MysqlDialect, sql, type KyselyPlugin } from 'kysely';
import { createPool } from 'mysql2';
import { domainDbCredentials, mysqlSslOptions } from '@koovela/platform-config';
import { newId, type Envelope, type Publisher, type Topology } from '@koovela/platform-outbox';
import { runWithContext } from '@koovela/platform-tenant-context';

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

/**
 * Tarefas de um domínio que rodam ao mesmo tempo em cada `workers`. Cada uma segura uma conexão da trava
 * até terminar; as demais esperam a vez.
 */
export const JOB_CONCURRENCY = 2;

/**
 * Roda uma tarefa periódica com a trava do banco; sem a trava (outro `workers` rodando), pula.
 *
 * A trava fica em `lockDb` (`domainLockDb`), nunca em `db`: a conexão da trava só é devolvida quando a
 * tarefa acaba, e a tarefa precisa de conexões de `db` para acabar. Com as duas no mesmo pool, tarefas
 * disparadas juntas tomavam todas as conexões e o domínio parava para sempre, com relay e consumidores.
 *
 * Cada rodada tem o próprio `correlation_id`, em UUID: os eventos que a tarefa publica o levam no envelope,
 * que recusa outro formato. O nome da tarefa vai no `request_id`, para o log.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function runJobOnce(db: Kysely<any>, lockDb: Kysely<any>, domain: string, job: DomainJob): Promise<'ran' | 'skipped'> {
  const name = `koovela:job:${domain}:${job.name}`;
  return lockDb.connection().execute(async (c) => {
    const got = await sql<{ got: number | null }>`SELECT GET_LOCK(${name}, 0) AS got`.execute(c);
    if (Number(got.rows[0]?.got) !== 1) return 'skipped';
    try {
      await runWithContext({ request_id: `job:${job.name}`, correlation_id: newId() }, () => job.run(db));
      return 'ran';
    } finally {
      await sql`SELECT RELEASE_LOCK(${name})`.execute(c);
    }
  });
}

/** Conexão do domínio com a credencial própria e o schema `koovela_<domínio>` (REQ-FND-028). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function domainDb(domain: string, host: string, port: number, database: string | null = `koovela_${domain}`, plugins: readonly KyselyPlugin[] = [], connectionLimit = 5): Kysely<any> {
  const { user, password } = domainDbCredentials(domain);
  return new Kysely({
    dialect: new MysqlDialect({
      pool: createPool({ host, port, user, password, ...(database ? { database } : {}), timezone: 'Z', connectionLimit, ...mysqlSslOptions() }),
    }),
    plugins: [...plugins],
  });
}

/** Conexões só para as travas das tarefas periódicas do domínio (ver `runJobOnce`). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function domainLockDb(domain: string, host: string, port: number, database?: string | null): Kysely<any> {
  return domainDb(domain, host, port, database, [], JOB_CONCURRENCY);
}

export async function selectDomains(registry: Readonly<Record<string, () => Promise<DomainModule>>>, names: readonly string[]): Promise<DomainModule[]> {
  const unknown = names.filter((n) => !(n in registry));
  if (unknown.length > 0) throw new Error(`domínios desconhecidos em KOOVELA_DOMAINS: ${unknown.join(', ')}`);
  return Promise.all(names.map((n) => (registry[n] as () => Promise<DomainModule>)()));
}
