import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dumpDirSource, hostExec, mysqlToolsEngine, type Exec, type MysqlEndpoint, type RestoreEngine } from './engine.ts';

/**
 * A restauração no host de dados (spec 002, T079; research R10; runbook docs/ops/runbooks/restaurar-tenant.md).
 * Sobe um MySQL temporário da imagem `restore-tools` (infra/host/restore/Dockerfile) na mesma rede
 * do MySQL principal, com a pasta do dump montada (o snapshot restaurado do restic), e roda o
 * motor. O contêiner temporário sai no fim, com ou sem sucesso.
 */
export interface DataHostOptions {
  /** Imagem `restore-tools` por digest (release.json). */
  readonly toolsImage: string;
  /** Contêiner do MySQL principal no host de dados. */
  readonly mainContainer: string;
  readonly mainPassword: string;
  /** Pasta do dump do dia, já restaurado do restic (montada no MySQL temporário no mesmo caminho). */
  readonly dumpDir: string;
  readonly exec?: Exec;
}

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** `Exec` dentro de um contêiner, com stdin. */
export const dockerExec =
  (exec: Exec, container: string): Exec =>
  (command, opts = {}) => {
    const envFlags = Object.keys(opts.env ?? {}).map((k) => `-e ${k}`).join(' ');
    return exec(`docker exec -i ${envFlags} ${container} sh -c ${q(command)}`, opts);
  };

const MYSQLSH_IMAGE = 'mysql@sha256:0f51e63e537a1f176423fa03ef559aabe6fa4372a53160a44bc7e75da7d15364';

export async function withDataHostEngine<T>(opts: DataHostOptions, fn: (engine: RestoreEngine) => Promise<T>): Promise<T> {
  const exec = opts.exec ?? hostExec;
  const name = `koovela-restore-${randomBytes(4).toString('hex')}`;
  const tempPassword = randomBytes(18).toString('base64url');
  const network = (await exec(`docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' ${opts.mainContainer}`)).toString('utf8').trim();
  await exec(
    `docker run -d --rm --name ${name} --network ${network} -e MYSQL_ROOT_PASSWORD -v ${opts.dumpDir}:${opts.dumpDir}:ro ${opts.toolsImage} --default-time-zone=+00:00 --skip-log-bin --local-infile=1`,
    { env: { MYSQL_ROOT_PASSWORD: tempPassword } },
  );
  try {
    for (let i = 0; ; i++) {
      try {
        await exec(`docker exec -e MYSQL_PWD ${name} mysqladmin -h 127.0.0.1 --protocol=tcp -uroot ping --silent`, { env: { MYSQL_PWD: tempPassword } });
        break;
      } catch (e) {
        if (i > 120) throw e;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    const temp: MysqlEndpoint = { exec: dockerExec(exec, name), clientArgs: '-uroot', password: tempPassword };
    const main: MysqlEndpoint = { exec: dockerExec(exec, opts.mainContainer), clientArgs: '-uroot', password: opts.mainPassword };
    const loadExec: Exec = (command, o = {}) =>
      exec(`docker run --rm --network ${network} -e MYSQLSH_PW -v ${opts.dumpDir}:${opts.dumpDir}:ro ${MYSQLSH_IMAGE} sh -c ${q(command)}`, o);
    const engine = mysqlToolsEngine({
      source: dumpDirSource({ dumpDir: opts.dumpDir, readText: (p) => readFile(p, 'utf8'), loadExec, targetHost: name }),
      temp,
      main,
      binlogs: { host: opts.mainContainer, port: 3306, user: 'root', password: opts.mainPassword },
    });
    return await fn(engine);
  } finally {
    await exec(`docker rm -f ${name}`).catch(() => undefined);
  }
}
