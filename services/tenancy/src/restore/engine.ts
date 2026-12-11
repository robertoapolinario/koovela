import { spawn } from 'node:child_process';

/**
 * Motor da restauração de um tenant (spec 002, T076; research R10; REQ-TEN-055). Três passos,
 * cada um com as ferramentas do MySQL num host:
 *   1. o snapshot do dia (só o schema do tenant) carregado num MySQL temporário (`SnapshotSource`);
 *   2. os binlogs reaplicados do ponto do snapshot até o instante pedido, só do schema do tenant
 *      (`mysqlbinlog --database --stop-datetime`);
 *   3. o schema restaurado copiado para o banco principal como `r_<hex32>_<ts>` (o espaço em uso
 *      não é tocado; a troca é outro passo, com aprovação: swap.ts).
 * Os comandos rodam por `Exec` (no host de dados, ou `docker exec` no MySQL temporário). Senhas vão
 * por `MYSQL_PWD`, nunca na linha de comando.
 */
export type Exec = (command: string, opts?: { readonly stdin?: Buffer; readonly env?: Readonly<Record<string, string>> }) => Promise<Buffer>;

export interface MysqlEndpoint {
  readonly exec: Exec;
  /** Argumentos do cliente para o servidor visto pelo próprio host (`-h … -P … -u …`). */
  readonly clientArgs: string;
  readonly password: string;
}

export interface SnapshotPoint {
  /** Arquivo e posição do binlog no instante do snapshot (de onde reaplicar). */
  readonly binlogFile: string;
  readonly binlogPosition: number;
  /** Versão por domínio do tenant no instante do snapshot (tag do backup, T088). */
  readonly versions: Readonly<Record<string, number>>;
}

export interface SnapshotSource {
  /** Carrega no MySQL temporário o snapshot mais recente anterior a `point`, só o schema pedido. */
  load(temp: MysqlEndpoint, schema: string, point: Date): Promise<SnapshotPoint>;
}

export interface BinlogOrigin {
  /** Como o MySQL temporário alcança o servidor principal para ler os binlogs. */
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
}

export interface RestoreEngine {
  restore(input: { readonly schema: string; readonly point: Date; readonly target: string }): Promise<SnapshotPoint>;
}

const IDENT = /^[a-z0-9_]{1,64}$/;
const ident = (s: string) => {
  if (!IDENT.test(s)) throw new Error(`identificador inválido: ${s}`);
  return s;
};
/** `YYYY-MM-DD HH:MM:SS` em UTC, como o `--stop-datetime` espera (servidor em +00:00). */
export const binlogDatetime = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ');

export function mysqlToolsEngine(opts: { readonly source: SnapshotSource; readonly temp: MysqlEndpoint; readonly main: MysqlEndpoint; readonly binlogs: BinlogOrigin }): RestoreEngine {
  return {
    async restore({ schema, point, target }) {
      const s = ident(schema);
      const r = ident(target);
      const snap = await opts.source.load(opts.temp, s, point);
      if (!/^[\w.-]+$/.test(snap.binlogFile)) throw new Error('arquivo de binlog inválido');
      // 2. binlogs do principal, só o schema do tenant, até o instante pedido. Em dois passos (arquivo e
      // depois aplicação), para uma falha do mysqlbinlog não sumir num pipe.
      const b = opts.binlogs;
      const events = `/tmp/restore-${s}.sql`;
      await opts.temp.exec(
        `mysqlbinlog --read-from-remote-server --get-server-public-key --skip-gtids --host=${b.host} --port=${b.port} --user=${b.user} --database=${s} ` +
          `--start-position=${snap.binlogPosition} --stop-datetime='${binlogDatetime(point)}' --to-last-log --result-file=${events} ${snap.binlogFile}`,
        { env: { MYSQL_PWD: b.password } },
      );
      await opts.temp.exec(`mysql ${opts.temp.clientArgs} ${s} < ${events} && rm -f ${events}`, { env: { MYSQL_PWD: opts.temp.password } });
      // 3. cópia para o principal com o nome do espaço restaurado (sem CREATE DATABASE nem USE do original).
      const dump = await opts.temp.exec(`mysqldump ${opts.temp.clientArgs} --single-transaction --skip-triggers --hex-blob --set-gtid-purged=OFF --no-tablespaces ${s}`, {
        env: { MYSQL_PWD: opts.temp.password },
      });
      await opts.main.exec(`mysql ${opts.main.clientArgs} -e "CREATE DATABASE ${r} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci"`, { env: { MYSQL_PWD: opts.main.password } });
      await opts.main.exec(`mysql ${opts.main.clientArgs} ${r}`, { stdin: dump, env: { MYSQL_PWD: opts.main.password } });
      return snap;
    },
  };
}

/** `Exec` no próprio host (host de dados), por `sh -c`. */
export const hostExec: Exec = (command, opts = {}) =>
  new Promise((resolve, reject) => {
    const child = spawn('sh', ['-c', command], { env: { ...process.env, ...opts.env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => out.push(c));
    child.stderr.on('data', (c: Buffer) => err.push(c));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(Object.assign(new Error(`comando falhou (${code})`), { code: 'restore_command_failed', stderr: Buffer.concat(err).toString('utf8').slice(0, 500) }))));
    child.stdin.end(opts.stdin ?? Buffer.alloc(0));
  });

/**
 * Snapshot do backup diário da 001 (`util.dumpInstance`), já restaurado do restic numa pasta do host
 * de dados (infra/host/restore/restore-tenant.sh) e montada no MySQL temporário: carrega só o schema
 * do tenant com `util.loadDump({ includeSchemas })` e lê do `@.json` o ponto do binlog e, de
 * `tenant-versions.tsv` (T088), as versões do tenant no instante da cópia.
 */
export function dumpDirSource(opts: { readonly dumpDir: string; readonly readText: (path: string) => Promise<string>; readonly loadExec?: Exec; readonly targetHost?: string }): SnapshotSource {
  return {
    async load(temp, schema) {
      const s = ident(schema);
      if (!/^[\w/.-]+$/.test(opts.dumpDir)) throw new Error('pasta do snapshot inválida');
      const run = opts.loadExec ?? temp.exec;
      const host = opts.targetHost ?? '127.0.0.1';
      await run(
        `mysqlsh --no-wizard --mysql -h ${host} -P 3306 -u root --password="$MYSQLSH_PW" --js -e "util.loadDump('${opts.dumpDir}', {includeSchemas: ['${s}'], loadUsers: false, threads: 2, skipBinlog: true, progressFile: ''})"`,
        { env: { MYSQLSH_PW: temp.password } },
      );
      const meta = JSON.parse(await opts.readText(`${opts.dumpDir}/@.json`)) as { binlogFile: string; binlogPosition: number };
      const tsv = await opts.readText(`${opts.dumpDir}/tenant-versions.tsv`).catch(() => '');
      const versions: Record<string, number> = {};
      for (const line of tsv.split('\n')) {
        const [schemaName, domain, version] = line.split('\t');
        if (schemaName === s && domain && version) versions[domain] = Number(version);
      }
      return { binlogFile: meta.binlogFile, binlogPosition: Number(meta.binlogPosition), versions };
    },
  };
}
