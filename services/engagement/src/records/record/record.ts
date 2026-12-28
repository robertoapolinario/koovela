import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { TeamCaller } from '../../http/caller.ts';
import { maskPhone } from '../contacts.ts';
import { assertReachesConsumer, NEVER_CLIENT, recordsReach, TWELVE_MONTHS_MS, type RecordsDeps, type RecordsReach } from '../reach.ts';

const HISTORY_LIMIT = 20;

/** `json` chega convertido do mysql2, ou como texto, conforme a coluna. */
export function parseTags(raw: unknown): string[] {
  const list: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  return Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string') : [];
}

export interface ProfileInput {
  readonly businessId?: string | undefined;
  readonly preferredName?: string | null | undefined;
  readonly preferredProfessionalId?: string | null | undefined;
  readonly operationalNote?: string | null | undefined;
  readonly tags?: readonly string[] | undefined;
}

/** Ficha do consumidor no negócio (P09; REQ-ANO-040 a 042). Pontos e tier esperam a spec 015. */
export class RecordsService {
  private readonly deps: RecordsDeps;

  constructor(deps: RecordsDeps) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  async getConsumerRecord(caller: TeamCaller, consumerId: string, businessId?: string) {
    const reach = await recordsReach(this.deps, caller, businessId);
    const now = this.now();
    await assertReachesConsumer(this.deps.care, reach, caller, consumerId, now);
    return this.view(reach, consumerId, now);
  }

  async updateConsumerProfile(caller: TeamCaller, consumerId: string, input: ProfileInput) {
    const reach = await recordsReach(this.deps, caller, input.businessId);
    if (caller.actorKind === 'support') throw new AppError('authz.forbidden', 403);
    const now = this.now();
    await assertReachesConsumer(this.deps.care, reach, caller, consumerId, now);

    // Campo ausente mantém o valor atual; `null` apaga.
    const changes = {
      ...(input.preferredName !== undefined ? { preferred_name: input.preferredName?.trim() || null } : {}),
      ...(input.preferredProfessionalId !== undefined ? { preferred_professional_id: input.preferredProfessionalId ? uuidToBin(input.preferredProfessionalId) : null } : {}),
      ...(input.operationalNote !== undefined ? { operational_note: input.operationalNote?.trim() || null } : {}),
      ...(input.tags ? { tags: JSON.stringify([...new Set(input.tags.map((t) => t.trim()).filter(Boolean))]) } : {}),
      updated_at: now,
    };
    await reach.tdb
      .insertInto('engagement_records_profile')
      .values({
        business_id: uuidToBin(reach.businessId),
        consumer_id: uuidToBin(consumerId),
        preferred_name: null,
        preferred_professional_id: null,
        operational_note: null,
        tags: null,
        ...changes,
      })
      .onDuplicateKeyUpdate(changes)
      .execute();
    return this.view(reach, consumerId, now);
  }

  private async view(reach: RecordsReach, consumerId: string, now: Date) {
    const { tdb, businessId } = reach;
    const consumer = uuidToBin(consumerId);
    const business = uuidToBin(businessId);
    const since = new Date(now.getTime() - TWELVE_MONTHS_MS);
    // O Gerente e a Recepção contam só o que houve nas filiais deles; o Colaborador vê a ficha inteira do negócio.
    const branches = reach.onlyOwnClients ? null : reach.branchIds;

    const [profile, contact, appointments, series, balances, reviews, alerts] = await Promise.all([
      tdb.selectFrom('engagement_records_profile').selectAll().where('business_id', '=', business).where('consumer_id', '=', consumer).executeTakeFirst(),
      this.deps.ports().consumer(consumerId),
      tdb
        .selectFrom('engagement_appointment_ref')
        .select(['appointment_id', 'start_at', 'timezone', 'branch_id', 'item_id', 'professional_id', 'state', 'completed_at'])
        .where('business_id', '=', business)
        .where('consumer_id', '=', consumer)
        .where('state', 'not in', NEVER_CLIENT)
        .$if(branches !== null, (q) => q.where('branch_id', 'in', (branches ?? []).map(uuidToBin)))
        .orderBy('start_at', 'desc')
        .execute(),
      tdb
        .selectFrom('engagement_records_series as s')
        .innerJoin('engagement_series_occurrence as o', 'o.series_id', 's.series_id')
        .innerJoin('engagement_appointment_ref as r', 'r.appointment_id', 'o.appointment_id')
        .select('s.series_id')
        .distinct()
        .where('s.consumer_id', '=', consumer)
        .where('s.state', '=', 'active')
        .where('r.business_id', '=', business)
        .$if(branches !== null, (q) => q.where('r.branch_id', 'in', (branches ?? []).map(uuidToBin)))
        .execute(),
      tdb
        .selectFrom('engagement_records_balance')
        .select('balance')
        .where('business_id', '=', business)
        .where('consumer_id', '=', consumer)
        .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', now)]))
        .execute(),
      tdb
        .selectFrom('engagement_review')
        .select((eb) => eb.fn.countAll().as('n'))
        .where('business_id', '=', business)
        .where('consumer_id', '=', consumer)
        .where('state', '<>', 'removed')
        .$if(branches !== null, (q) => q.where('branch_id', 'in', (branches ?? []).map(uuidToBin)))
        .executeTakeFirstOrThrow(),
      this.deps.care.withActiveAlert(tdb, businessId, [consumer]),
    ]);

    const paid = reach.seesSpend ? await this.paidByAppointment(reach, appointments.map((a) => a.appointment_id)) : null;
    const visits = appointments.filter((a) => a.completed_at !== null);
    const lastVisit = Math.max(0, ...visits.map((a) => a.completed_at?.getTime() ?? 0));

    return {
      business_id: businessId,
      consumer_id: consumerId,
      health: reach.health,
      display_name: contact?.name ?? null,
      phone: reach.seesContact ? (contact?.phone ?? null) : null,
      phone_masked: maskPhone(contact?.phone),
      email: reach.seesContact ? (contact?.email ?? null) : null,
      preferred_name: profile?.preferred_name ?? null,
      preferred_professional_id: profile?.preferred_professional_id ? binToUuid(profile.preferred_professional_id) : null,
      operational_note: profile?.operational_note ?? null,
      tags: parseTags(profile?.tags ?? null),
      summary: {
        last_visit_at: lastVisit > 0 ? new Date(lastVisit).toISOString() : null,
        visits_12m: visits.filter((a) => (a.completed_at as Date) >= since).length,
        spend_12m_cents: paid && [...paid.values()].flat().reduce((sum, p) => sum + (p.paid_at >= since ? Number(p.cents) : 0), 0),
        no_shows_12m: appointments.filter((a) => a.state === 'NO_SHOW' && a.start_at >= since).length,
        active_series: series.length,
        package_balances: balances.reduce((sum, b) => sum + Math.max(0, Number(b.balance)), 0),
        reviews_count: Number(reviews.n),
        has_active_alert: alerts.has(consumerId),
      },
      history: appointments.slice(0, HISTORY_LIMIT).map((a) => ({
        appointment_id: binToUuid(a.appointment_id),
        start_at: a.start_at.toISOString(),
        timezone: a.timezone,
        branch_id: binToUuid(a.branch_id),
        item_id: binToUuid(a.item_id),
        professional_id: a.professional_id ? binToUuid(a.professional_id) : null,
        state: a.state,
        paid_cents: paid && (paid.get(binToUuid(a.appointment_id)) ?? []).reduce((sum, p) => sum + Number(p.cents), 0),
      })),
    };
  }

  private async paidByAppointment(reach: RecordsReach, appointmentIds: readonly Buffer[]): Promise<Map<string, { paid_at: Date; cents: bigint }[]>> {
    const paid = new Map<string, { paid_at: Date; cents: bigint }[]>();
    if (appointmentIds.length === 0) return paid;
    const rows = await reach.tdb
      .selectFrom('engagement_records_payment')
      .selectAll()
      .where('appointment_id', 'in', [...appointmentIds])
      .where('voided', '=', false)
      .where('paid_at', 'is not', null)
      .execute();
    for (const row of rows) {
      const key = binToUuid(row.appointment_id as Buffer);
      paid.set(key, [...(paid.get(key) ?? []), { paid_at: row.paid_at as Date, cents: BigInt(row.amount_cents) - BigInt(row.refunded_cents) }]);
    }
    return paid;
  }
}
