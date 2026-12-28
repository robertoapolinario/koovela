import type { DomainJob } from '@koovela/platform-runtime';
import { binToUuid } from '@koovela/platform-tenancy';
import type { EngagementPorts } from '../clients/ports.ts';
import type { Enabled } from '../release-flag.ts';
import { perTenantJob } from '../reviews/tenant-job.ts';
import type { EngagementSpaces } from '../tenant-db.ts';

const BATCH = 200;
const PARALLEL = 10;
const STALE_MS = 24 * 60 * 60_000;

/** Sem acento e em minúsculas, para a busca por começo do nome. */
export const normalizeName = (name: string): string =>
  name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .trim();

/** `+5511988884321` vira `(11) 9••••-4321`. */
export function maskPhone(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
  if (digits.length < 10) return null;
  return `(${digits.slice(0, 2)}) ${digits.length === 11 ? digits.charAt(2) : ''}••••-${digits.slice(-4)}`;
}

/** Aplica `run` a todos, no máximo `PARALLEL` por vez. */
export async function inParallel<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += PARALLEL) out.push(...(await Promise.all(items.slice(i, i + PARALLEL).map(run))));
  return out;
}

export interface ContactsJobDeps {
  readonly spaces: () => EngagementSpaces;
  readonly enabled: () => Promise<Enabled>;
  readonly ports: () => EngagementPorts;
  readonly now?: () => Date;
}

/** Copia da 003 o nome e o celular mascarado de quem já agendou aqui, um lote por vez; refaz a cada 24 h. */
export async function syncRecordContacts(deps: ContactsJobDeps, tenantId: string): Promise<number> {
  if (!(await deps.enabled())(tenantId)) return 0;
  const now = deps.now?.() ?? new Date();
  const tdb = deps.spaces().tenant(tenantId);
  const due = await tdb
    .selectFrom('engagement_appointment_ref as r')
    .leftJoin('engagement_records_contact as c', 'c.consumer_id', 'r.consumer_id')
    .select('r.consumer_id')
    .distinct()
    .where((eb) => eb.or([eb('c.consumer_id', 'is', null), eb('c.synced_at', '<', new Date(now.getTime() - STALE_MS))]))
    .limit(BATCH)
    .execute();
  await inParallel(due, async ({ consumer_id }) => {
    const contact = await deps.ports().consumer(binToUuid(consumer_id));
    const values = {
      display_name: contact?.name ?? null,
      display_name_norm: contact ? normalizeName(contact.name) : null,
      phone_masked: maskPhone(contact?.phone),
      synced_at: now,
    };
    await tdb.insertInto('engagement_records_contact').values({ consumer_id, ...values }).onDuplicateKeyUpdate(values).execute();
  });
  return due.length;
}

export const recordContactsJob = (deps: ContactsJobDeps): DomainJob => perTenantJob('records-contacts', 60_000, (tenantId) => syncRecordContacts(deps, tenantId));
