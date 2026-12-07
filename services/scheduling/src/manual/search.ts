import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb } from '../db.ts';

export interface TenantClientSearchItem {
  readonly consumer_id: string;
  readonly display_name: string;
  readonly pre_registered: boolean;
}

/**
 * Busca clientes do tenant por nome em cache (`scheduling_client_link`) ou por telefone HMAC via `identity`
 * (T030; REQ-AGE-041): nunca expõe telefone, e-mail ou lista global de usuários.
 */
export async function searchTenantClients(
  deps: { readonly tenant: Kysely<SchedulingTenantDb>; readonly ports: SchedulingPorts },
  input: { readonly query: string },
): Promise<TenantClientSearchItem[]> {
  const q = input.query.trim();
  const byName = await deps.tenant
    .selectFrom('scheduling_client_link')
    .select(['consumer_id', 'display_name_cache', 'pre_registered'])
    .where('display_name_cache', 'like', `%${q}%`)
    .orderBy('updated_at', 'desc')
    .limit(20)
    .execute();

  const seen = new Set<string>();
  const items: TenantClientSearchItem[] = [];
  for (const r of byName) {
    const id = binToUuid(r.consumer_id);
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      consumer_id: id,
      display_name: r.display_name_cache,
      pre_registered: Boolean(Number(r.pre_registered)),
    });
  }

  const digits = q.replace(/\D+/g, '');
  if (digits.length >= 8 && deps.ports.identity?.lookupConsumerByPhone) {
    const match = await deps.ports.identity.lookupConsumerByPhone({ phone: q }).catch(() => null);
    if (match && !seen.has(match.consumer_id)) {
      const link = await deps.tenant
        .selectFrom('scheduling_client_link')
        .select(['display_name_cache', 'pre_registered'])
        .where('consumer_id', '=', uuidToBin(match.consumer_id))
        .executeTakeFirst();
      items.unshift({
        consumer_id: match.consumer_id,
        display_name: link?.display_name_cache ?? 'Cliente cadastrado',
        pre_registered: link ? Boolean(Number(link.pre_registered)) : false,
      });
    }
  }

  return items;
}
