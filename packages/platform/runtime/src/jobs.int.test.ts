import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { domainDb, domainLockDb, JOB_CONCURRENCY, runJobOnce, type DomainJob } from './index.ts';

// Trava das tarefas periódicas (spec 002, T078/T081): os `workers` disparam juntas todas as tarefas do
// domínio um minuto depois de subir. Com a trava no mesmo pool da tarefa, cinco tarefas bastavam para o
// domínio parar para sempre, sem publicar evento nem rodar tarefa.
let mysql: StartedMySqlContainer;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let db: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let lockDb: Kysely<any>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let otherLockDb: Kysely<any>;

beforeAll(async () => {
  mysql = await startMysql();
  process.env['MYSQL_USER_DEMO'] = 'root';
  process.env['MYSQL_PASSWORD_DEMO'] = 'test-root';
  db = domainDb('demo', mysql.getHost(), mysql.getPort(), null);
  lockDb = domainLockDb('demo', mysql.getHost(), mysql.getPort(), null);
  otherLockDb = domainLockDb('demo', mysql.getHost(), mysql.getPort(), null);
}, 180_000);

afterAll(async () => {
  delete process.env['MYSQL_USER_DEMO'];
  delete process.env['MYSQL_PASSWORD_DEMO'];
  // Encerrar o MySQL primeiro: se o teste falhar por travamento, `destroy` esperaria para sempre.
  await mysql?.stop();
  await Promise.allSettled([db, lockDb, otherLockDb].map((d) => Promise.race([d?.destroy(), new Promise((r) => setTimeout(r, 2000))])));
});

const within = <T>(ms: number, p: Promise<T>): Promise<T | 'travou'> => {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<'travou'>((r) => (timer = setTimeout(() => r('travou'), ms)))]).finally(() => clearTimeout(timer));
};

describe('runJobOnce', () => {
  it('com a trava em outro `workers`, pula; quando ele termina ou falha, roda', async () => {
    let release = () => undefined as void;
    let started = () => undefined as void;
    const isRunning = new Promise<void>((r) => (started = r));
    const slow: DomainJob = { name: 'unica', everyMs: 60_000, run: () => new Promise<void>((r) => ((release = r), started())) };
    const first = runJobOnce(db, otherLockDb, 'demo', slow);
    await isRunning;
    expect(await runJobOnce(db, lockDb, 'demo', { ...slow, run: async () => undefined })).toBe('skipped');
    release();
    expect(await first).toBe('ran');
    await expect(runJobOnce(db, otherLockDb, 'demo', { ...slow, run: async () => Promise.reject(new Error('falhou')) })).rejects.toThrow('falhou');
    expect(await runJobOnce(db, lockDb, 'demo', { ...slow, run: async () => undefined })).toBe('ran');
  });

  it('muitas tarefas do domínio disparadas juntas terminam todas, com o banco livre para o relay', async () => {
    let running = 0;
    let peak = 0;
    const done: string[] = [];
    const jobs: DomainJob[] = Array.from({ length: 12 }, (_, i) => ({
      name: `tarefa-${i}`,
      everyMs: 60_000,
      run: async (d) => {
        peak = Math.max(peak, ++running);
        await sql`SELECT SLEEP(0.05)`.execute(d);
        await d.transaction().execute((trx) => sql`SELECT 1`.execute(trx));
        running--;
        done.push(`tarefa-${i}`);
      },
    }));
    const all = Promise.all(jobs.map((j) => runJobOnce(db, lockDb, 'demo', j)));
    expect(await within(10_000, sql`SELECT 1`.execute(db).then(() => 'livre'))).toBe('livre');
    expect(await within(20_000, all)).toEqual(jobs.map(() => 'ran'));
    expect(done).toHaveLength(jobs.length);
    expect(peak).toBe(JOB_CONCURRENCY);
  });
});
