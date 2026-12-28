import type { Kysely } from 'kysely';
import { record, type AuditProfile } from '@koovela/platform-audit';
import { matrix } from '@koovela/platform-authz';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { EngagementPorts } from '../../clients/ports.ts';
import type { CareAlertState, EngagementTenantDb } from '../../db.ts';
import { DOMAIN } from '../../domain.ts';
import type { TeamCaller } from '../../http/caller.ts';
import type { Enabled } from '../../release-flag.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { MANAGER_CARE_NOTE_GRANT, tenantDbAccessDeps } from '../access/access.ts';
import type { CareConsentService, RequestMeta } from '../consent/consent.ts';
import { careAlertsKekFromConfig, createAlertKey, openAlertKey, openAlertText, sealAlertText } from './crypto.ts';
import { enqueueCareAlertChanged } from './events.ts';

export const ALERT_MAX_BODY_LEN = 140;
/** Limite da consulta de nomes à identidade. */
const MAX_AUTHORS = 100;
export const ALERT_BODY_AAD = 'engagement_care_alert.body';

export interface CareAlertView {
  readonly alert_id: string;
  readonly consumer_id: string;
  readonly business_id: string;
  readonly author_id: string;
  /** Só na lista. O alerta aparece mesmo sem o nome. */
  readonly author_name?: string | null;
  readonly body: string;
  readonly state: CareAlertState;
  readonly deactivated_by: string | null;
  readonly deactivated_at: string | null;
  readonly created_at: string;
}

export interface CareAlertsDeps {
  readonly spaces: EngagementSpaces;
  readonly consent: CareConsentService;
  readonly enabled: () => Promise<Enabled>;
  readonly ports: () => EngagementPorts;
  readonly kek?: (() => Buffer) | undefined;
  readonly now?: (() => Date) | undefined;
}

export class CareAlertsService {
  private readonly deps: CareAlertsDeps;

  constructor(deps: CareAlertsDeps) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private kek(): Buffer {
    return this.deps.kek ? this.deps.kek() : careAlertsKekFromConfig();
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

  private async canReadContent(
    tdb: Kysely<EngagementTenantDb>,
    caller: TeamCaller,
    businessId: string,
    consumerId: string,
    now: Date,
  ): Promise<boolean> {
    if (caller.actorKind === 'support' || caller.roles.includes('support') || caller.roles.includes('sre')) {
      return false;
    }
    if (caller.roles.includes('owner')) return true;
    if (caller.roles.includes('manager') && caller.grants?.includes(MANAGER_CARE_NOTE_GRANT) && (await this.inBranches(tdb, caller, businessId, consumerId))) return true;
    if (!caller.roles.includes('professional') || !caller.professionalId) return false;
    const deps = tenantDbAccessDeps(tdb);
    const who = { tenantId: caller.tenantId, professionalId: caller.professionalId };
    if (await deps.isFormerProfessional(who)) return false;
    return deps.hasActiveAttendance({ ...who, businessId, consumerId, now });
  }

  /** O alerta não tem filial: o Gerente alcança o de quem já teve agendamento numa filial dele. */
  private async inBranches(tdb: Kysely<EngagementTenantDb>, caller: TeamCaller, businessId: string, consumerId: string): Promise<boolean> {
    if (!caller.branchScope) return true;
    if (caller.branchScope.length === 0) return false;
    const row = await tdb
      .selectFrom('engagement_appointment_ref')
      .select('appointment_id')
      .where('business_id', '=', uuidToBin(businessId))
      .where('consumer_id', '=', uuidToBin(consumerId))
      .where('branch_id', 'in', caller.branchScope.map((id) => uuidToBin(id)))
      .limit(1)
      .executeTakeFirst();
    return Boolean(row);
  }

  async listAlerts(caller: TeamCaller, consumerId: string, businessIdOpt: string | undefined, meta: RequestMeta) {
    await this.ensureEnabled(caller.tenantId);
    if (caller.actorKind === 'support' || caller.roles.includes('support') || caller.roles.includes('sre')) {
      throw new AppError('authz.forbidden', 403);
    }
    const now = this.now();
    const tdb = this.deps.spaces.tenant(caller.tenantId);
    const businessId = await this.resolveBusinessId(caller.tenantId, businessIdOpt);

    const activeRows = await tdb
      .selectFrom('engagement_care_alert')
      .selectAll()
      .where('business_id', '=', uuidToBin(businessId))
      .where('consumer_id', '=', uuidToBin(consumerId))
      .where('state', '=', 'active')
      .orderBy('created_at', 'desc')
      .execute();

    const hasActive = activeRows.length > 0;
    const allowContent = await this.canReadContent(tdb, caller, businessId, consumerId, now);

    const action = allowContent ? 'care_alert.read_content' : 'care_alert.read';
    await record(tdb, DOMAIN, {
      category: matrix.actions[action]?.audit_category ?? 'tenant_admin',
      action,
      result: 'allowed',
      actor: { id: caller.accountId, profile: (caller.roles[0] ?? 'staff') as AuditProfile },
      tenantId: caller.tenantId,
      target: { type: 'care_alert', id: consumerId },
      ip: meta.ip,
      requestId: meta.requestId,
      correlationId: meta.correlationId,
      details: { has_active_alert: hasActive, content_visible: allowContent },
    });

    if (!allowContent || !hasActive) {
      return { has_active_alert: hasActive, items: [] as CareAlertView[] };
    }

    const authors = [...new Set(activeRows.map((r) => binToUuid(r.author_id)))].slice(0, MAX_AUTHORS);
    const names = (await this.deps.ports().staffNames?.(caller.tenantId, authors).catch(() => undefined)) ?? {};
    const items: CareAlertView[] = [];
    for (const row of activeRows) {
      const keyRow = await tdb
        .selectFrom('engagement_care_alert_key')
        .select('wrapped_dek')
        .where('key_ref', '=', row.key_ref)
        .executeTakeFirst();
      if (!keyRow) continue;
      const dek = openAlertKey(this.kek(), keyRow.wrapped_dek);
      items.push({
        alert_id: binToUuid(row.alert_id),
        consumer_id: binToUuid(row.consumer_id),
        business_id: binToUuid(row.business_id),
        author_id: binToUuid(row.author_id),
        author_name: names[binToUuid(row.author_id)] ?? null,
        body: openAlertText(dek, row.body, ALERT_BODY_AAD),
        state: row.state,
        deactivated_by: row.deactivated_by ? binToUuid(row.deactivated_by) : null,
        deactivated_at: row.deactivated_at ? row.deactivated_at.toISOString() : null,
        created_at: row.created_at.toISOString(),
      });
    }

    return { has_active_alert: hasActive, items };
  }

  async createAlert(
    caller: TeamCaller,
    consumerId: string,
    input: { readonly businessId?: string | undefined; readonly body: string },
    meta: RequestMeta,
  ): Promise<CareAlertView> {
    await this.ensureEnabled(caller.tenantId);
    if (caller.actorKind === 'support' || caller.roles.includes('support') || caller.roles.includes('sre')) {
      throw new AppError('authz.forbidden', 403);
    }
    if (!caller.roles.includes('professional') && !caller.roles.includes('owner')) {
      throw new AppError('authz.forbidden', 403);
    }
    const trimmed = input.body.trim();
    if (trimmed.length === 0 || trimmed.length > ALERT_MAX_BODY_LEN) {
      throw new AppError('platform.validation_error', 422);
    }

    const businessId = await this.resolveBusinessId(caller.tenantId, input.businessId);
    await this.deps.consent.requireGranted(caller.tenantId, businessId, consumerId);

    const now = this.now();
    const alertId = newId();
    const recKey = createAlertKey(this.kek());
    const sealed = sealAlertText(recKey.dek, trimmed, ALERT_BODY_AAD);
    const tdb = this.deps.spaces.tenant(caller.tenantId);

    await tdb.transaction().execute(async (trx) => {
      await trx
        .insertInto('engagement_care_alert_key')
        .values({ key_ref: uuidToBin(recKey.keyRef), wrapped_dek: recKey.wrappedDek, created_at: now })
        .execute();
      await trx
        .insertInto('engagement_care_alert')
        .values({
          alert_id: uuidToBin(alertId),
          consumer_id: uuidToBin(consumerId),
          business_id: uuidToBin(businessId),
          author_id: uuidToBin(caller.accountId),
          body: sealed,
          state: 'active',
          key_ref: uuidToBin(recKey.keyRef),
          deactivated_by: null,
          deactivated_at: null,
          created_at: now,
        })
        .execute();
      await enqueueCareAlertChanged(trx, caller.tenantId, {
        alertId,
        consumerId,
        businessId,
        action: 'created',
        actor: { type: 'user', id: caller.accountId },
      });
      await record(trx, DOMAIN, {
        category: matrix.actions['care_alert.write']?.audit_category ?? 'tenant_admin',
        action: 'care_alert.write',
        result: 'allowed',
        actor: { id: caller.accountId, profile: (caller.roles[0] ?? 'professional') as AuditProfile },
        tenantId: caller.tenantId,
        target: { type: 'care_alert', id: alertId },
        ip: meta.ip,
        requestId: meta.requestId,
        correlationId: meta.correlationId,
        details: { operation: 'create' },
      });
    });

    return {
      alert_id: alertId,
      consumer_id: consumerId,
      business_id: businessId,
      author_id: caller.accountId,
      body: trimmed,
      state: 'active',
      deactivated_by: null,
      deactivated_at: null,
      created_at: now.toISOString(),
    };
  }

  async deactivateAlert(caller: TeamCaller, alertId: string, meta: RequestMeta) {
    await this.ensureEnabled(caller.tenantId);
    if (caller.actorKind === 'support' || caller.roles.includes('support') || caller.roles.includes('sre')) {
      throw new AppError('authz.forbidden', 403);
    }
    const now = this.now();
    const tdb = this.deps.spaces.tenant(caller.tenantId);
    const row = await tdb
      .selectFrom('engagement_care_alert')
      .selectAll()
      .where('alert_id', '=', uuidToBin(alertId))
      .executeTakeFirst();
    if (!row) throw new AppError('platform.not_found', 404);

    const isAuthor = binToUuid(row.author_id) === caller.accountId;
    if (!isAuthor && !caller.roles.includes('owner')) {
      throw new AppError('care.not_alert_author', 403);
    }

    await tdb.transaction().execute(async (trx) => {
      await trx
        .updateTable('engagement_care_alert')
        .set({ state: 'deactivated', deactivated_by: uuidToBin(caller.accountId), deactivated_at: now })
        .where('alert_id', '=', row.alert_id)
        .execute();
      await enqueueCareAlertChanged(trx, caller.tenantId, {
        alertId,
        consumerId: binToUuid(row.consumer_id),
        businessId: binToUuid(row.business_id),
        action: 'deactivated',
        actor: { type: 'user', id: caller.accountId },
      });
      await record(trx, DOMAIN, {
        category: matrix.actions['care_alert.write']?.audit_category ?? 'tenant_admin',
        action: 'care_alert.write',
        result: 'allowed',
        actor: { id: caller.accountId, profile: (caller.roles[0] ?? 'owner') as AuditProfile },
        tenantId: caller.tenantId,
        target: { type: 'care_alert', id: alertId },
        ip: meta.ip,
        requestId: meta.requestId,
        correlationId: meta.correlationId,
        details: { operation: 'deactivate' },
      });
    });

    return {
      alert_id: alertId,
      state: 'deactivated' as const,
      deactivated_by: caller.accountId,
      deactivated_at: now.toISOString(),
    };
  }
}

/** Quais destes consumidores têm alerta ativo, para o indicativo da ficha e da base. Nunca lê o texto. */
export async function consumersWithActiveAlert(tdb: Kysely<EngagementTenantDb>, businessId: string, consumerIds: readonly Buffer[]): Promise<Set<string>> {
  if (consumerIds.length === 0) return new Set();
  const rows = await tdb
    .selectFrom('engagement_care_alert')
    .select('consumer_id')
    .distinct()
    .where('business_id', '=', uuidToBin(businessId))
    .where('consumer_id', 'in', [...consumerIds])
    .where('state', '=', 'active')
    .execute();
  return new Set(rows.map((r) => binToUuid(r.consumer_id)));
}
