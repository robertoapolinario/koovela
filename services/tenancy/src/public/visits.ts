import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { uuidToBin, binToUuid, runWithTenant, redisKey } from '@koovela/platform-tenancy';
import type { TenantSchemaDb } from '../db.ts';
import type { Spaces } from '../tenant-db.ts';
import { recordVisit } from '../metrics.ts';

/**
 * Visitas à página pública (spec 005, T050; research R10; REQ-NEG-045, SC-006): cada abertura conta no
 * Redis por (negócio, filial, origem, dia), com o tenant como prefixo da chave (CONST II), e um job
 * horário grava em `tenancy_page_visit_daily` e zera os contadores. Agregado, sem identificar o
 * visitante. A origem segue em cookie de primeira parte até o agendamento (spec 009).
 */
export type Source = 'link' | 'qr' | 'direct';
export const ZERO = '00000000-0000-0000-0000-000000000000';
export const SOURCES: readonly Source[] = ['link', 'qr', 'direct'];
export const parseSource = (s: unknown): Source => ((SOURCES as readonly unknown[]).includes(s) ? (s as Source) : 'direct');

export interface Counter {
  incr(key: string): Promise<unknown>;
  expire(key: string, seconds: number): Promise<unknown>;
  scanKeys(pattern: string): Promise<string[]>;
  getdel(key: string): Promise<string | null>;
}

export const dayIn = (tz: string, at: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(at);

export async function countVisit(counter: Counter, tenantId: string, input: { readonly businessId: string; readonly branchId?: string | null; readonly source: Source; readonly at?: Date }): Promise<void> {
  const day = dayIn('America/Sao_Paulo', input.at ?? new Date());
  const key = runWithTenant(tenantId, () => redisKey('visits', input.businessId, input.branchId ?? ZERO, input.source, day));
  await counter.incr(key);
  await counter.expire(key, 3 * 86_400);
  recordVisit(input.source);
}

/** Job horário `page-visits-flush`: soma no dia e apaga o contador (GETDEL; nada se perde entre os dois). */
export async function flushVisits(counter: Counter, spaces: Pick<Spaces, 'tenant'>): Promise<number> {
  let n = 0;
  for (const key of await counter.scanKeys('t:*:visits:*')) {
    const m = /^t:([0-9a-f-]{36}):visits:([0-9a-f-]{36}):([0-9a-f-]{36}):(link|qr|direct):(\d{4}-\d{2}-\d{2})$/.exec(key);
    if (!m) continue;
    const raw = await counter.getdel(key);
    const add = Number(raw ?? 0);
    if (!add) continue;
    const [, tenant, business, branch, source, date] = m as unknown as [string, string, string, string, Source, string];
    const t = spaces.tenant(tenant);
    await t
      .insertInto('tenancy_page_visit_daily')
      .values({ business_id: uuidToBin(business), branch_key: uuidToBin(branch), source, date, visits: add })
      .onDuplicateKeyUpdate((eb) => ({ visits: eb('visits', '+', add) }))
      .execute();
    n += add;
  }
  return n;
}

export async function pageVisits(tenant: Kysely<TenantSchemaDb>, businessId: string, from: string, to: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) throw new AppError('platform.validation', 400);
  const rows = await tenant.selectFrom('tenancy_page_visit_daily').selectAll().where('business_id', '=', uuidToBin(businessId)).where('date', '>=', from).where('date', '<=', to).orderBy('date').execute();
  return {
    items: rows.map((r) => ({
      date: typeof r.date === 'string' ? r.date.slice(0, 10) : r.date.toISOString().slice(0, 10),
      branch_id: binToUuid(r.branch_key) === ZERO ? null : binToUuid(r.branch_key),
      source: r.source,
      visits: Number(r.visits),
    })),
  };
}

/** Redis como contador (ioredis). */
export function redisCounter(redis: { incr(k: string): Promise<number>; expire(k: string, s: number): Promise<number>; scan(cursor: string, ...args: (string | number)[]): Promise<[string, string[]]>; getdel(k: string): Promise<string | null> }): Counter {
  return {
    // eslint-disable-next-line koovela/no-unprefixed-cache -- a chave chega pronta de redisKey() (countVisit) ou do SCAN de t:*:visits:*
    incr: (k) => redis.incr(k),
    // eslint-disable-next-line koovela/no-unprefixed-cache -- a chave chega pronta de redisKey() (countVisit) ou do SCAN de t:*:visits:*
    expire: (k, s) => redis.expire(k, s),
    // eslint-disable-next-line koovela/no-unprefixed-cache -- a chave chega pronta de redisKey() (countVisit) ou do SCAN de t:*:visits:*
    getdel: (k) => redis.getdel(k),
    async scanKeys(pattern) {
      const out: string[] = [];
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 500);
        out.push(...keys);
        cursor = next;
      } while (cursor !== '0');
      return out;
    },
  };
}
