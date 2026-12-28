import type { Kysely, Transaction } from 'kysely';
import { newId, type Envelope, type Topology } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { WorkforceTenantDb } from './db.ts';
import { publishWorkforceEvent } from './events.ts';
import type { OpeningHoursView, WorkforcePorts } from './ports.ts';
import type { WorkforceSpaces } from './tenant-db.ts';
import { uuidV5 } from './uuid-v5.ts';

/**
 * Projeções locais de negócio, filial e horários (especificação 007) e consumidores de eventos
 * de `tenancy.events` e `identity.events` (idempotentes via `workforce_inbox`).
 */
export const tenancyBusinessSyncTopology: Topology = {
  exchange: 'tenancy.events',
  queue: 'workforce.tenancy.sync',
  bindings: [
    'tenancy.client.onboarded.v1',
    'tenancy.business.created.v1',
    'tenancy.business.updated.v1',
    'tenancy.business.published.v1',
    'tenancy.business.unpublished.v1',
    'tenancy.slug.changed.v1',
    'tenancy.branch.created.v1',
    'tenancy.branch.updated.v1',
    'tenancy.branch.cloned.v1',
    'tenancy.branch.hours_changed.v1',
  ],
  dlq: 'workforce.tenancy.sync.dlq',
};

export async function upsertBusinessRef(
  tdb: Kysely<WorkforceTenantDb>,
  b: {
    readonly business_id: string;
    readonly slug: string;
    readonly vertical_code: string;
    readonly cluster?: string;
    readonly health_restrictions?: boolean;
    readonly price_display: 'public' | 'never';
    readonly state: 'draft' | 'published' | 'unpublished';
  },
): Promise<void> {
  const id = uuidToBin(b.business_id);
  const existing = await tdb.selectFrom('workforce_business_ref').select('business_id').where('business_id', '=', id).executeTakeFirst();
  const patch = {
    slug: b.slug,
    vertical_code: b.vertical_code,
    cluster: b.cluster ?? 'A',
    health_restrictions: b.health_restrictions ?? false,
    price_display: b.price_display,
    state: b.state,
    updated_at: new Date(),
  };
  if (existing) {
    await tdb.updateTable('workforce_business_ref').set(patch).where('business_id', '=', id).execute();
  } else {
    await tdb.insertInto('workforce_business_ref').values({ business_id: id, ...patch }).execute();
  }
}

export async function upsertBranchRef(
  tdb: Kysely<WorkforceTenantDb>,
  b: {
    readonly branch_id: string;
    readonly business_id: string;
    readonly name: string;
    readonly slug?: string | null;
    readonly timezone?: string;
    readonly state: 'draft' | 'active' | 'paused' | 'closed';
  },
): Promise<void> {
  const id = uuidToBin(b.branch_id);
  const existing = await tdb.selectFrom('workforce_branch_ref').select('branch_id').where('branch_id', '=', id).executeTakeFirst();
  const patch = {
    business_id: uuidToBin(b.business_id),
    name: b.name,
    slug: b.slug ?? null,
    timezone: b.timezone ?? 'America/Sao_Paulo',
    state: b.state,
    updated_at: new Date(),
  };
  if (existing) {
    await tdb.updateTable('workforce_branch_ref').set(patch).where('branch_id', '=', id).execute();
  } else {
    await tdb.insertInto('workforce_branch_ref').values({ branch_id: id, ...patch }).execute();
  }
}

export async function upsertBranchHoursView(
  tdb: Kysely<WorkforceTenantDb>,
  branchId: string,
  businessId: string,
  hours: OpeningHoursView,
): Promise<void> {
  const id = uuidToBin(branchId);
  const existing = await tdb.selectFrom('workforce_branch_hours_view').select('branch_id').where('branch_id', '=', id).executeTakeFirst();
  const patch = {
    business_id: uuidToBin(businessId),
    timezone: hours.timezone,
    weekly_json: JSON.stringify(hours.weekly),
    exceptions_json: JSON.stringify(hours.exceptions),
    version: hours.version,
    updated_at: new Date(),
  };
  if (existing) {
    await tdb.updateTable('workforce_branch_hours_view').set(patch).where('branch_id', '=', id).execute();
  } else {
    await tdb.insertInto('workforce_branch_hours_view').values({ branch_id: id, ...patch }).execute();
  }
}

export function tenancySyncConsumer(spaces: () => WorkforceSpaces, ports?: () => WorkforcePorts) {
  return {
    topology: tenancyBusinessSyncTopology,
    async handle(_globalDb: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      const tenantId = env.tenant_id;
      const tdb = spaces().tenant(tenantId);
      const ran = await tdb.transaction().execute(async (tx: Transaction<WorkforceTenantDb>) => {
        const res = await tx
          .insertInto('workforce_inbox')
          .values({ consumer: 'workforce.tenancy.sync', event_id: env.event_id })
          .ignore()
          .executeTakeFirst();
        if (Number(res.numInsertedOrUpdatedRows ?? 0n) === 0) return false;
        const d = env.data as Record<string, unknown>;
        if (env.event_type === 'tenancy.client.onboarded.v1') {
          const path = d.path as string | undefined;
          const businessId = d.business_id as string | undefined;
          const branchId = d.branch_id as string | undefined;
          const personId = (d.owner_person_id ?? d.person_id) as string | undefined;
          const displayName = (d.display_name as string | undefined) ?? 'Titular';
          if (businessId && branchId) {
            await upsertBusinessRef(tx, {
              business_id: businessId,
              slug: (d.slug as string | undefined) ?? `negocio-${businessId.slice(-8)}`,
              vertical_code: (d.vertical_code as string | undefined) ?? 'hair',
              price_display: (d.price_display as 'public' | 'never' | undefined) ?? 'public',
              state: 'draft',
            });
            await upsertBranchRef(tx, {
              branch_id: branchId,
              business_id: businessId,
              name: (d.branch_name as string | undefined) ?? 'Principal',
              timezone: (d.timezone as string | undefined) ?? 'America/Sao_Paulo',
              state: 'active',
            });
          }
          // Solo onboarding (T014, REQ-EQP-004): cria colaborador vinculado ao dono automaticamente
          if (path === 'solo' && businessId && branchId && personId) {
            const proId = uuidV5(`solo:${tenantId}:${businessId}:${personId}`);
            const exists = await tx.selectFrom('workforce_professional').select('professional_id').where('professional_id', '=', uuidToBin(proId)).executeTakeFirst();
            if (!exists) {
              const startDate = new Date().toISOString().slice(0, 10);
              await tx
                .insertInto('workforce_professional')
                .values({
                  professional_id: uuidToBin(proId),
                  business_id: uuidToBin(businessId),
                  person_id: uuidToBin(personId),
                  display_name: displayName.slice(0, 80),
                  bio: null,
                  specialties: JSON.stringify([]),
                  photo_media_id: null,
                  photo_url: null,
                  image_consent_at: null,
                  council: null,
                  registration_number: null,
                  registration_uf: null,
                  state: 'active',
                  recipient_state: 'pending',
                })
                .execute();
              const engId = newId();
              await tx
                .insertInto('workforce_engagement')
                .values({
                  engagement_id: uuidToBin(engId),
                  professional_id: uuidToBin(proId),
                  business_id: uuidToBin(businessId),
                  kind: 'commissioned',
                  start_date: startDate,
                  end_date: null,
                  state: 'active',
                })
                .execute();
              await tx
                .insertInto('workforce_engagement_history')
                .values({
                  history_id: uuidToBin(newId()),
                  engagement_id: uuidToBin(engId),
                  professional_id: uuidToBin(proId),
                  kind: 'commissioned',
                  effective_from: startDate,
                  effective_to: null,
                  changed_by: uuidToBin(personId),
                })
                .execute();
              await tx
                .insertInto('workforce_professional_branch')
                .values({ professional_id: uuidToBin(proId), branch_id: uuidToBin(branchId) })
                .execute();
              await publishWorkforceEvent(
                tx,
                'workforce.professional.created.v1',
                { professional_id: proId, person_id: personId, business_id: businessId, branch_ids: [branchId] },
                { tenantId, actorType: 'system', actorId: 'tenancy-onboarding', correlationId: env.correlation_id },
              );
            }
          }
          return true;
        }
        if (env.event_type.startsWith('tenancy.business.') || env.event_type === 'tenancy.slug.changed.v1') {
          if (typeof d.business_id === 'string') {
            await upsertBusinessRef(tx, {
              business_id: d.business_id,
              slug: String(d.slug ?? d.new_slug ?? ''),
              vertical_code: String(d.vertical_code ?? 'hair'),
              price_display: d.price_display === 'never' ? 'never' : 'public',
              state: env.event_type === 'tenancy.business.published.v1' ? 'published' : env.event_type === 'tenancy.business.unpublished.v1' ? 'unpublished' : (d.state as 'draft' | 'published' | 'unpublished') ?? 'draft',
            });
          }
          return true;
        }
        if (env.event_type === 'tenancy.branch.cloned.v1') {
          const sourceId = d.source_branch_id as string | undefined;
          const targetId = (d.branch_id ?? d.target_branch_id) as string | undefined;
          const businessId = d.business_id as string | undefined;
          if (!sourceId || !targetId || !businessId) return true;
          await upsertBranchRef(tx, {
            branch_id: targetId,
            business_id: businessId,
            name: String(d.name ?? 'Filial clonada'),
            slug: (d.slug as string | null | undefined) ?? null,
            timezone: (d.timezone as string | undefined) ?? 'America/Sao_Paulo',
            state: 'active',
          });
          const srcHours = await tx.selectFrom('workforce_branch_hours_view').selectAll().where('branch_id', '=', uuidToBin(sourceId)).executeTakeFirst();
          if (srcHours) {
            await tx
              .insertInto('workforce_branch_hours_view')
              .values({
                branch_id: uuidToBin(targetId),
                business_id: uuidToBin(businessId),
                timezone: srcHours.timezone,
                weekly_json: typeof srcHours.weekly_json === 'string' ? srcHours.weekly_json : JSON.stringify(srcHours.weekly_json),
                exceptions_json: typeof srcHours.exceptions_json === 'string' ? srcHours.exceptions_json : JSON.stringify(srcHours.exceptions_json),
                version: srcHours.version,
              })
              .execute();
          }
          // Copia vínculos de filial sem clonar escalas sobrepostas (evita conflito entre filiais D52)
          const pros = await tx.selectFrom('workforce_professional_branch').select('professional_id').where('branch_id', '=', uuidToBin(sourceId)).execute();
          for (const p of pros) {
            await tx
              .insertInto('workforce_professional_branch')
              .values({ professional_id: p.professional_id, branch_id: uuidToBin(targetId) })
              .ignore()
              .execute();
          }
          return true;
        }
        if (env.event_type === 'tenancy.branch.hours_changed.v1') {
          const branchId = d.branch_id as string | undefined;
          if (!branchId) return true;
          const br = await tx.selectFrom('workforce_branch_ref').select('business_id').where('branch_id', '=', uuidToBin(branchId)).executeTakeFirst();
          const hours = ports ? await ports().tenancy.getBranchHours({ tenantId, branchId }) : null;
          if (hours && br) {
            await upsertBranchHoursView(tx, branchId, binToUuid(br.business_id), hours);
          }
          const pros = await tx.selectFrom('workforce_professional_branch').select('professional_id').where('branch_id', '=', uuidToBin(branchId)).execute();
          const now = new Date();
          const horizon = new Date(now.getTime() + 90 * 86_400_000);
          for (const p of pros) {
            await publishWorkforceEvent(
              tx,
              'workforce.availability.changed.v1',
              { professional_id: binToUuid(p.professional_id), branch_id: branchId, from: now.toISOString(), to: horizon.toISOString(), cause: 'branch_hours' },
              { tenantId, actorType: 'system', actorId: 'branch-hours-sync', correlationId: env.correlation_id },
            );
          }
          return true;
        }
        if (env.event_type.startsWith('tenancy.branch.') && typeof d.branch_id === 'string' && typeof d.business_id === 'string') {
          await upsertBranchRef(tx, {
            branch_id: d.branch_id,
            business_id: d.business_id,
            name: String(d.name ?? 'Filial'),
            slug: (d.slug as string | null | undefined) ?? null,
            timezone: (d.timezone as string | undefined) ?? 'America/Sao_Paulo',
            state: (d.state as 'draft' | 'active' | 'paused' | 'closed') ?? 'active',
          });
        }
        return true;
      });
      return ran ? 'applied' : 'duplicate';
    },
  };
}
