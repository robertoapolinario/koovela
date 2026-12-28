import { createHash } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { EngagementPorts } from '../../clients/ports.ts';
import type { TeamCaller } from '../../http/caller.ts';
import type { Enabled } from '../../release-flag.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';

export const MAX_OPERATIONAL_NOTE_LEN = 500;
export const PREFERENCES_WARNING = 'Preferências operacionais: não registre dados de saúde neste campo.';

export function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function hashFullPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  return createHash('sha256').update(digits, 'utf8').digest('hex');
}

function maskPhone(phone: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, '');
  if (digits.length < 4) return '****';
  return `****-${digits.slice(-4)}`;
}

function parseTags(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === 'string');
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      return [];
    }
  }
  return [];
}

export interface RecordsDeps {
  readonly spaces: EngagementSpaces;
  readonly enabled: () => Promise<Enabled>;
  readonly ports: () => EngagementPorts;
  readonly now?: (() => Date) | undefined;
}

export class RecordsService {
  private readonly deps: RecordsDeps;

  constructor(deps: RecordsDeps) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private async ensureEnabled(tenantId: string): Promise<void> {
    const check = await this.deps.enabled();
    if (!check(tenantId)) throw new AppError('platform.not_found', 404);
  }

  private async resolveBusinessId(tenantId: string, businessId?: string): Promise<string> {
    const businesses = await this.deps.ports().businesses(tenantId);
    const biz = businessId ? businesses.find((b) => b.business_id === businessId) : businesses[0];
    if (!biz) throw new AppError('platform.not_found', 404);
    return biz.business_id;
  }

  async getConsumerRecord(caller: TeamCaller, consumerId: string, businessIdOpt?: string) {
    await this.ensureEnabled(caller.tenantId);
    const businessId = await this.resolveBusinessId(caller.tenantId, businessIdOpt);
    const tdb = this.deps.spaces.tenant(caller.tenantId);

    const profile = await tdb
      .selectFrom('engagement_records_profile')
      .selectAll()
      .where('business_id', '=', uuidToBin(businessId))
      .where('consumer_id', '=', uuidToBin(consumerId))
      .executeTakeFirst();

    let summaryQuery = tdb
      .selectFrom('engagement_records_summary')
      .selectAll()
      .where('business_id', '=', uuidToBin(businessId))
      .where('consumer_id', '=', uuidToBin(consumerId));
    if (caller.roles.includes('manager') && !caller.roles.includes('owner') && caller.branchScope?.length) {
      summaryQuery = summaryQuery.where(
        'branch_id',
        'in',
        caller.branchScope.map((id) => uuidToBin(id)),
      );
    }
    const summaries = await summaryQuery.execute();

    const visits12m = summaries.reduce((acc, r) => acc + Number(r.visits_12m), 0);
    const noShows12m = summaries.reduce((acc, r) => acc + Number(r.no_shows_12m), 0);
    const spend12mCents = summaries.reduce((acc, r) => acc + BigInt(r.spend_12m_cents), 0n);
    const activeSeries = summaries.reduce((acc, r) => acc + Number(r.active_series), 0);
    const packageBalances = summaries.reduce((acc, r) => acc + Number(r.package_balances), 0);
    const reviewsCount = summaries.reduce((acc, r) => acc + Number(r.reviews_count), 0);
    const hasActiveAlert = summaries.some((r) => Boolean(Number(r.has_active_alert)));
    const lastVisit = summaries
      .map((r) => r.last_visit_at)
      .filter((d): d is Date => Boolean(d))
      .sort((a, b) => b.getTime() - a.getTime())[0];

    const isSupport = caller.actorKind === 'support' || caller.roles.includes('support');
    const canSeeSpend = caller.roles.includes('owner') || caller.roles.includes('manager');

    return {
      business_id: businessId,
      consumer_id: consumerId,
      display_name: profile?.display_name ?? null,
      phone_masked: isSupport ? '****' : maskPhone(profile?.phone_masked ?? null),
      preferred_name: profile?.preferred_name ?? null,
      preferred_professional_id: profile?.preferred_professional_id ? binToUuid(profile.preferred_professional_id) : null,
      operational_note: profile?.operational_note ?? null,
      tags: parseTags(profile?.tags),
      preferences_warning: PREFERENCES_WARNING,
      summary: {
        last_visit_at: lastVisit ? lastVisit.toISOString() : null,
        visits_12m: visits12m,
        spend_12m_cents: canSeeSpend ? spend12mCents.toString() : null,
        no_shows_12m: noShows12m,
        active_series: activeSeries,
        package_balances: packageBalances,
        reviews_count: reviewsCount,
        has_active_alert: hasActiveAlert,
      },
    };
  }

  async updateConsumerProfile(
    caller: TeamCaller,
    consumerId: string,
    input: {
      readonly businessId?: string | undefined;
      readonly preferredName?: string | null | undefined;
      readonly preferredProfessionalId?: string | null | undefined;
      readonly operationalNote?: string | null | undefined;
      readonly tags?: readonly string[] | undefined;
    },
  ) {
    await this.ensureEnabled(caller.tenantId);
    if (caller.actorKind === 'support' || caller.roles.includes('support') || caller.roles.includes('sre')) {
      throw new AppError('authz.forbidden', 403);
    }
    if (input.operationalNote && input.operationalNote.length > MAX_OPERATIONAL_NOTE_LEN) {
      throw new AppError('platform.validation_error', 422);
    }
    const businessId = await this.resolveBusinessId(caller.tenantId, input.businessId);
    const tdb = this.deps.spaces.tenant(caller.tenantId);
    const now = this.now();

    const tagsJson = input.tags ? JSON.stringify(input.tags) : null;
    await tdb
      .insertInto('engagement_records_profile')
      .values({
        business_id: uuidToBin(businessId),
        consumer_id: uuidToBin(consumerId),
        display_name: null,
        display_name_norm: null,
        phone_masked: null,
        phone_hash: null,
        preferred_name: input.preferredName ?? null,
        preferred_professional_id: input.preferredProfessionalId ? uuidToBin(input.preferredProfessionalId) : null,
        operational_note: input.operationalNote ?? null,
        tags: tagsJson,
        updated_at: now,
      })
      .onDuplicateKeyUpdate({
        preferred_name: input.preferredName ?? null,
        preferred_professional_id: input.preferredProfessionalId ? uuidToBin(input.preferredProfessionalId) : null,
        operational_note: input.operationalNote ?? null,
        ...(tagsJson !== null ? { tags: tagsJson } : {}),
        updated_at: now,
      })
      .execute();

    return this.getConsumerRecord(caller, consumerId, businessId);
  }
}
