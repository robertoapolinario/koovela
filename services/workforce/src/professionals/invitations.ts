import type { Kysely } from 'kysely';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { DomainModule } from '@koovela/platform-runtime';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { WorkforceGlobalDb } from '../db.ts';
import { listTenantIdsFromSchemata } from '../events.ts';
import type { AcceptedInvitationsPort } from '../ports.ts';
import type { WorkforceSpaces } from '../tenant-db.ts';

/** O convite sai logo depois do cadastro: é a distância aceita para ligar os cadastros sem o convite gravado. */
const SAME_REQUEST_MS = 60_000;
const TENANT_PAGE = 200;

/**
 * Liga a pessoa que aceitou o convite ao cadastro do colaborador (spec 007). Sem essa ligação ela entra no
 * aplicativo e não encontra a própria agenda, escala, comissão nem avisos.
 *
 * O cadastro é achado pelo convite gravado. Os anteriores a esta coluna são achados por quem convidou e pela
 * hora, e só quando há um único candidato dos dois lados: na dúvida, ninguém é ligado.
 */
export async function linkAcceptedInvites(spaces: WorkforceSpaces, tenantId: string, accepted: AcceptedInvitationsPort): Promise<number> {
  const db = spaces.tenant(tenantId);
  const waiting = await db
    .selectFrom('workforce_professional as p')
    .innerJoin('workforce_engagement_history as h', 'h.professional_id', 'p.professional_id')
    .select(['p.professional_id', 'p.invitation_id', 'p.created_at', 'h.changed_by', 'h.created_at as history_at'])
    .where('p.person_id', 'is', null)
    .where('p.state', '=', 'active')
    .orderBy('h.created_at')
    .execute();
  if (waiting.length === 0) return 0;

  // Quem cadastrou é o autor da primeira linha do histórico.
  const pros = new Map<string, { readonly invitationId: string | null; readonly createdAt: number; readonly createdBy: string }>();
  for (const w of waiting) {
    const id = binToUuid(w.professional_id);
    if (!pros.has(id)) pros.set(id, { invitationId: w.invitation_id ? binToUuid(w.invitation_id) : null, createdAt: w.created_at.getTime(), createdBy: binToUuid(w.changed_by) });
  }
  const linked = await db.selectFrom('workforce_professional').select('person_id').where('person_id', 'is not', null).where('state', '=', 'active').execute();
  const taken = new Set(linked.map((l) => binToUuid(l.person_id as Buffer)));

  const people = (await accepted(tenantId)).filter((p) => !taken.has(p.person_id));
  const candidates = people.map((person) => ({
    personId: person.person_id,
    pros: [...pros].filter(([, pro]) =>
      person.invitations.some((i) => {
        if (pro.invitationId) return i.invitation_id === pro.invitationId;
        const delay = new Date(i.created_at).getTime() - pro.createdAt;
        return i.invited_by === pro.createdBy && delay >= 0 && delay <= SAME_REQUEST_MS;
      }),
    ),
  }));

  let count = 0;
  for (const c of candidates) {
    const [only, ...others] = c.pros;
    if (!only || others.length > 0) continue;
    if (candidates.some((o) => o !== c && o.pros.some(([id]) => id === only[0]))) continue;
    const r = await db
      .updateTable('workforce_professional')
      .set({ person_id: uuidToBin(c.personId), updated_at: new Date() })
      .where('professional_id', '=', uuidToBin(only[0]))
      .where('person_id', 'is', null)
      .executeTakeFirst();
    count += Number(r.numUpdatedRows);
  }
  return count;
}

const STAFF_JOINED = 'identity.staff.joined.v1';

export const staffJoinedTopology: Topology = {
  exchange: 'identity.events',
  queue: 'workforce.staff_joined',
  bindings: [STAFF_JOINED],
  dlq: 'workforce.staff_joined.dlq',
};

/** Aceite do convite: liga na hora. Repetir o evento não muda nada, porque só cadastro sem pessoa é ligado. */
export function staffJoinedConsumer(spaces: () => WorkforceSpaces, accepted: () => AcceptedInvitationsPort): NonNullable<DomainModule['consumers']>[number] {
  return {
    topology: staffJoinedTopology,
    async handle(_db, env: Envelope) {
      if (!env.tenant_id || (env.data as { role?: string }).role !== 'professional') return 'ignored';
      return (await linkAcceptedInvites(spaces(), env.tenant_id, accepted())) > 0 ? 'linked' : 'nothing_to_link';
    },
  };
}

/** Alcança quem aceitou antes desta ligação existir e o aceite que chegou antes de o convite ser gravado. */
export async function linkAcceptedInvitesEverywhere(spaces: WorkforceSpaces, accepted: AcceptedInvitationsPort, db: Kysely<WorkforceGlobalDb> = spaces.platform): Promise<number> {
  let total = 0;
  for (let offset = 0; ; offset += TENANT_PAGE) {
    const tenantIds = await listTenantIdsFromSchemata(TENANT_PAGE, offset, db);
    for (const tenantId of tenantIds) {
      total += await linkAcceptedInvites(spaces, tenantId, accepted).catch((e: { code?: string }) => {
        if (e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR') return 0;
        throw e;
      });
    }
    if (tenantIds.length < TENANT_PAGE) return total;
  }
}
