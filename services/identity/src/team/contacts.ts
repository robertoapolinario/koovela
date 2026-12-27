import type { Kysely } from 'kysely';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityCrypto } from '../crypto.ts';
import { jsonList, type IdentityDb } from '../db.ts';

export interface StaffContact {
  readonly person_id: string;
  readonly role: 'owner' | 'manager' | 'professional';
  readonly name: string;
  readonly email: string;
}

const ROLES = ['owner', 'manager', 'professional'] as const;

/**
 * Quem recebe um aviso da filial (spec 016, REQ-AVA-021): os Proprietários, os Gerentes que a alcançam e o
 * colaborador indicado, uma vez cada. Só pela API interna; conta inativa ou sem e-mail confirmado fica de fora.
 */
export async function listStaffContacts(
  deps: { readonly db: Kysely<IdentityDb>; readonly crypto: IdentityCrypto },
  input: { readonly tenantId: string; readonly branchId: string; readonly personId: string | null },
): Promise<{ items: StaffContact[] }> {
  const rows = await deps.db
    .selectFrom('identity_tenant_membership as m')
    .innerJoin('identity_person as p', 'p.person_id', 'm.person_id')
    .innerJoin('identity_staff_account as a', 'a.person_id', 'm.person_id')
    .select(['m.person_id', 'm.role', 'm.branch_scope', 'p.display_name', 'a.email'])
    .where('m.tenant_id', '=', uuidToBin(input.tenantId))
    .where('m.state', '=', 'active')
    .where('m.role', 'in', ROLES)
    .where('a.state', 'in', ['active', 'temporarily_locked'])
    .where('a.email_verified_at', 'is not', null)
    .execute();
  const items = new Map<string, StaffContact>();
  for (const role of ROLES) {
    for (const r of rows) {
      const personId = binToUuid(r.person_id);
      if (r.role !== role || items.has(personId)) continue;
      if (role === 'manager' && !(jsonList(r.branch_scope)?.includes(input.branchId) ?? true)) continue;
      if (role === 'professional' && personId !== input.personId) continue;
      items.set(personId, { person_id: personId, role, name: deps.crypto.open('identity_person.display_name', r.display_name), email: deps.crypto.open('identity_staff_account.email', r.email) });
    }
  }
  return { items: [...items.values()] };
}
