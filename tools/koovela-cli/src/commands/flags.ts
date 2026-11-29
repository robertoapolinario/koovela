import { Redis } from 'ioredis';
import { loadKeys } from '@koovela/platform-config';
import { affectedTenants, DEFINITIONS, redisSnapshotSource, type FlagConfig, type FlagKey } from '@koovela/platform-flags';
import { generateTenants } from '@koovela/testing-tenants';
import { parseArgs } from './args.ts';
import { callCore, CoreError, type CallCore } from './core-client.ts';

/**
 * `pnpm koovela flags <subcomando>` (spec 004):
 *   - `simulate <chave> --tenants N` (T040): quantos dos N tenants sintéticos a regra liga. A regra vem de
 *     `--percentage`, `--include`, `--exclude`, `--salt` e `--default`, ou, sem elas, do snapshot vigente
 *     no Redis (`flags:snapshot:<KOOVELA_ENV>`). Serve para prever uma porcentagem antes de salvar.
 *   - `hygiene` (T059): verificação de vencidas e sem uso, sob demanda.
 */
export const FLAGS_HELP = `uso: pnpm koovela flags <subcomando>

  simulate <chave> --tenants <N> [--percentage <0-10000>] [--include <id,id>] [--exclude <id,id>] [--salt <s>] [--default true|false]
  hygiene                                   flags vencidas e sem uso (o mesmo da tarefa semanal)`;

const list = (v: string | true | undefined) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);

export async function flagsCommand(argv: readonly string[], snapshotConfig: (key: string) => Promise<FlagConfig | undefined> = redisConfig, call: CallCore = callCore): Promise<number> {
  const { positional, flags } = parseArgs(argv);
  if (positional[0] === 'simulate' && positional[1]) {
    const key = positional[1];
    if (!(key in DEFINITIONS)) {
      console.error(`✖ flag desconhecida: ${key} (veja packages/contracts/flags/flags.yaml)`);
      return 2;
    }
    const n = Number(flags.tenants ?? 100);
    if (!Number.isInteger(n) || n < 1 || n > 100_000) {
      console.error('✖ --tenants entre 1 e 100000');
      return 2;
    }
    const custom = ['percentage', 'include', 'exclude', 'salt', 'default'].some((k) => k in flags);
    const config: FlagConfig | undefined = custom
      ? {
          default: flags.default === 'true',
          ...(flags.percentage !== undefined ? { percentage: Number(flags.percentage) } : {}),
          ...(list(flags.include) ? { include: list(flags.include) as string[] } : {}),
          ...(list(flags.exclude) ? { exclude: list(flags.exclude) as string[] } : {}),
          ...(typeof flags.salt === 'string' ? { salt: flags.salt } : {}),
        }
      : await snapshotConfig(key);
    if (!config) {
      console.error('✖ sem regra: passe --percentage/--include/… ou suba o ambiente (pnpm koovela up) para ler o snapshot');
      return 1;
    }
    const tenants = generateTenants(n).map((t) => ({ tenantId: t.tenant_id }));
    const on = affectedTenants(key as FlagKey, config, tenants);
    console.log(`✔ ${key}: liga para ${on} de ${n} tenants sintéticos (${((on / n) * 100).toFixed(1)}%)`);
    return 0;
  }
  if (positional[0] === 'hygiene') {
    try {
      const token = loadKeys(['GATEWAY_SERVICE_TOKEN']).GATEWAY_SERVICE_TOKEN;
      const r = await call<{ expired: string[]; unused: string[]; reactivated: string[] }>({ method: 'POST', path: '/v1/internal/backoffice/flags/hygiene', headers: token ? { 'x-koovela-gateway-token': token } : {} });
      console.log(`✔ higiene: vencidas [${r.expired.join(', ')}] · sem uso [${r.unused.join(', ')}] · reativadas [${r.reactivated.join(', ')}]`);
      return 0;
    } catch (e) {
      console.error(`✖ ${e instanceof CoreError ? `${e.status} ${e.code}` : (e as Error).message}`);
      return 1;
    }
  }
  console.log(FLAGS_HELP);
  return 2;
}

async function redisConfig(key: string): Promise<FlagConfig | undefined> {
  const k = loadKeys(['REDIS_URL', 'KOOVELA_ENV']);
  const redis = new Redis(String(k.REDIS_URL), { maxRetriesPerRequest: 1, lazyConnect: true });
  try {
    await redis.connect();
    return (await redisSnapshotSource(redis, String(k.KOOVELA_ENV)).get())?.flags[key]?.config;
  } catch {
    return undefined;
  } finally {
    redis.disconnect();
  }
}
