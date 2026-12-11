import { describe, expect, it } from 'vitest';
import { dumpDirSource, mysqlToolsEngine, type Exec } from './engine.ts';

describe('dumpDirSource + mysqlToolsEngine', () => {
  it('usa loadExec/targetHost com MYSQLSH_PW e --skip-gtids no mysqlbinlog', async () => {
    const calls: { where: string; cmd: string; env?: Readonly<Record<string, string>> }[] = [];
    const rec =
      (where: string): Exec =>
      async (cmd, opts) => {
        calls.push({ where, cmd, ...(opts?.env ? { env: opts.env } : {}) });
        return Buffer.from('-- dump');
      };
    const source = dumpDirSource({
      dumpDir: '/srv/koovela/restore/dump-2026-12-11',
      readText: async (p) =>
        p.endsWith('@.json') ? JSON.stringify({ binlogFile: 'binlog.000005', binlogPosition: 1234 }) : 't_abcd\tcatalog\t2\n',
      loadExec: rec('mysqlsh'),
      targetHost: 'koovela-restore-test1234',
    });
    const engine = mysqlToolsEngine({
      source,
      temp: { exec: rec('temp'), clientArgs: '-uroot', password: 'pw-t' },
      main: { exec: rec('main'), clientArgs: '-uroot', password: 'pw-m' },
      binlogs: { host: 'koovela-data-mysql-1', port: 3306, user: 'root', password: 'pw-m' },
    });

    const snap = await engine.restore({ schema: 't_abcd', point: new Date('2026-12-11T17:15:00Z'), target: 'r_abcd_1' });
    expect(snap).toEqual({ binlogFile: 'binlog.000005', binlogPosition: 1234, versions: { catalog: 2 } });
    expect(calls[0]?.where).toBe('mysqlsh');
    expect(calls[0]?.cmd).toContain('--mysql -h koovela-restore-test1234 -P 3306 -u root --password="$MYSQLSH_PW"');
    expect(calls[0]?.cmd).toContain("progressFile: ''");
    expect(calls[0]?.env?.MYSQLSH_PW).toBe('pw-t');
    expect(calls[1]?.where).toBe('temp');
    expect(calls[1]?.cmd).toContain('--skip-gtids');
    expect(calls[1]?.cmd).toContain("--stop-datetime='2026-12-11 17:15:00'");
  });
});
