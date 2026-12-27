import { createHash, randomBytes } from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import { record } from '@koovela/platform-audit';
import { matrix } from '@koovela/platform-authz';
import { AppError } from '@koovela/platform-errors';
import { createLogger } from '@koovela/platform-logger';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { BusinessDocumentView, BusinessView, EngagementPorts } from '../../clients/ports.ts';
import type { CareConsentChannel, CareConsentState, EngagementGlobalDb, EngagementTenantDb } from '../../db.ts';
import { DOMAIN } from '../../domain.ts';
import type { TeamCaller } from '../../http/caller.ts';
import type { Enabled } from '../../release-flag.ts';
import { listTenantIds, type EngagementSpaces } from '../../tenant-db.ts';
import { enqueueCareConsentChanged } from '../events.ts';

const log = createLogger({ service: 'engagement', level: 'info' });

/** Prazo para pedido sem resposta virar `no_answer` e o link único vencer (spec 020, D73: 7 dias corridos). */
export const CONSENT_TTL_MS = 7 * 24 * 60 * 60_000;
export const MISSING_DOCUMENT_REASON = 'Cadastre o CPF ou CNPJ em Configurações › Dados cadastrais para ligar as anotações de atendimento.';

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const TEAM_ROLES = new Set(['owner', 'manager', 'receptionist', 'professional']);
const UNKNOWN_SCHEMA_CODES = new Set(['ER_BAD_DB_ERROR', 'ER_NO_SUCH_TABLE', 'ER_DBACCESS_DENIED_ERROR', 'ER_TABLEACCESS_DENIED_ERROR']);

export interface RequestMeta {
  readonly ip: string;
  readonly userAgent?: string | undefined;
  readonly requestId: string;
  readonly correlationId: string;
}

export interface CareConsentDeps {
  readonly spaces: EngagementSpaces;
  readonly enabled: () => Promise<Enabled>;
  readonly ports: () => EngagementPorts;
  readonly now?: (() => Date) | undefined;
}

interface TextRow {
  readonly version: string;
  readonly title: string;
  readonly body: string;
  readonly broadens_use: number | boolean;
}

const sha256Hex = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');
const truncateUa = (ua: string | undefined): string | null => (ua ? ua.slice(0, 256) : null);

function tenantFromToken(token: string): string | null {
  if (!TOKEN_RE.test(token)) return null;
  try {
    const buf = Buffer.from(token, 'base64url');
    if (buf.length < 32) return null;
    return binToUuid(buf.subarray(0, 16));
  } catch {
    return null;
  }
}

export function formatConsentBody(body: string, businessName: string, documentFormatted: string | null): string {
  return body
    .replaceAll('[Nome do negócio]', businessName)
    .replaceAll('[CNPJ / CPF mascarado]', documentFormatted ?? 'documento não cadastrado');
}

function compareVersionDesc(a: TextRow, b: TextRow): number {
  const na = Number(a.version);
  const nb = Number(b.version);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return nb - na;
  return b.version.localeCompare(a.version);
}

async function allTextsDesc(globalDb: Kysely<EngagementGlobalDb>): Promise<TextRow[]> {
  const rows = await globalDb.selectFrom('engagement_care_consent_text').select(['version', 'title', 'body', 'broadens_use']).execute();
  return [...rows].sort(compareVersionDesc);
}

function needsReconsent(grantedVersion: string, textsDesc: readonly TextRow[]): boolean {
  const idx = textsDesc.findIndex((t) => t.version === grantedVersion);
  if (idx === -1) return true;
  for (let i = 0; i < idx; i++) {
    if (Number(textsDesc[i]!.broadens_use)) return true;
  }
  return false;
}

async function expireStaleForPair(trx: Transaction<EngagementTenantDb> | Kysely<EngagementTenantDb>, businessId: string, consumerId: string, now: Date): Promise<void> {
  await trx
    .updateTable('engagement_care_consent')
    .set({ state: 'no_answer' })
    .where('business_id', '=', uuidToBin(businessId))
    .where('holder_consumer_id', '=', uuidToBin(consumerId))
    .where('state', '=', 'requested')
    .where('expires_at', '<=', now)
    .execute();
}

async function registerIndices(globalDb: Kysely<EngagementGlobalDb>, tenantId: string, businessId: string, consumerId?: string): Promise<void> {
  await globalDb
    .insertInto('engagement_care_business_tenant')
    .ignore()
    .values({ business_id: uuidToBin(businessId), tenant_id: uuidToBin(tenantId) })
    .execute();
  if (consumerId) {
    await globalDb
      .insertInto('engagement_care_consumer_tenant')
      .values({ consumer_id: uuidToBin(consumerId), tenant_id: uuidToBin(tenantId), updated_at: new Date() })
      .onDuplicateKeyUpdate({ updated_at: new Date() })
      .execute();
  }
}

export class CareConsentService {
  private readonly deps: CareConsentDeps;

  constructor(deps: CareConsentDeps) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private async ensureEnabled(tenantId: string): Promise<void> {
    const check = await this.deps.enabled();
    if (!check(tenantId)) throw new AppError('platform.not_found', 404);
  }

  private async loadBusinessAndDoc(tenantId: string, businessId?: string): Promise<{ biz: BusinessView; all: readonly BusinessView[]; doc: BusinessDocumentView }> {
    const ports = this.deps.ports();
    const all = await ports.businesses(tenantId);
    const biz = businessId ? all.find((b) => b.business_id === businessId) : all[0];
    if (!biz) throw new AppError('platform.not_found', 404);
    const doc = (await ports.businessDocument?.(tenantId, biz.business_id)) ?? {
      business_id: biz.business_id,
      name: biz.name ?? 'Estabelecimento',
      person_type: 'company' as const,
      document_formatted: 'documento informado',
      has_document: true,
    };
    return { biz, all, doc };
  }

  private async resolveEffectiveSettings(tenantId: string, biz: BusinessView, doc: BusinessDocumentView) {
    const tdb = this.deps.spaces.tenant(tenantId);
    const row = await tdb
      .selectFrom('engagement_care_settings')
      .select(['notes_enabled', 'template_set_id'])
      .where('business_id', '=', uuidToBin(biz.business_id))
      .executeTakeFirst();
    const canEnable = doc.has_document;
    const rawEnabled = row ? Boolean(Number(row.notes_enabled)) : Boolean(biz.health_restrictions);
    const notesEnabled = canEnable ? rawEnabled : false;
    return {
      business_id: biz.business_id,
      business_name: doc.name || biz.name || 'Estabelecimento',
      vertical_code: 'default',
      health_restrictions: Boolean(biz.health_restrictions),
      notes_enabled: notesEnabled,
      template_set_id: row?.template_set_id ? binToUuid(row.template_set_id) : null,
      has_document: doc.has_document,
      can_enable_notes: canEnable,
      missing_document_reason: canEnable ? null : MISSING_DOCUMENT_REASON,
    };
  }

  async getSettings(caller: TeamCaller, businessId?: string) {
    await this.ensureEnabled(caller.tenantId);
    if (!caller.roles.includes('owner')) throw new AppError('authz.forbidden', 403);
    const { biz, all, doc } = await this.loadBusinessAndDoc(caller.tenantId, businessId);
    const ports = this.deps.ports();
    const items = await Promise.all(
      all.map(async (b) => {
        const bDoc = b.business_id === biz.business_id ? doc : ((await ports.businessDocument?.(caller.tenantId, b.business_id)) ?? doc);
        return this.resolveEffectiveSettings(caller.tenantId, b, bDoc);
      }),
    );
    const current = items.find((i) => i.business_id === biz.business_id) ?? items[0]!;
    return {
      business_id: current.business_id,
      notes_enabled: current.notes_enabled,
      template_set_id: current.template_set_id,
      has_document: current.has_document,
      can_enable_notes: current.can_enable_notes,
      missing_document_reason: current.missing_document_reason,
      items,
    };
  }

  async setSettings(
    caller: TeamCaller,
    input: { readonly businessId?: string | undefined; readonly notesEnabled?: boolean | undefined; readonly templateSetId?: string | null | undefined },
    meta: RequestMeta,
  ) {
    await this.ensureEnabled(caller.tenantId);
    if (!caller.roles.includes('owner')) throw new AppError('authz.forbidden', 403);
    const { biz, doc } = await this.loadBusinessAndDoc(caller.tenantId, input.businessId);
    if (input.notesEnabled === true && !doc.has_document) throw new AppError('care.document_required', 422);
    const now = this.now();
    const tdb = this.deps.spaces.tenant(caller.tenantId);
    const existing = await tdb
      .selectFrom('engagement_care_settings')
      .select(['notes_enabled', 'template_set_id'])
      .where('business_id', '=', uuidToBin(biz.business_id))
      .executeTakeFirst();
    const nextEnabled = input.notesEnabled ?? (existing ? Boolean(Number(existing.notes_enabled)) : Boolean(biz.health_restrictions));
    const nextTemplate = input.templateSetId !== undefined ? (input.templateSetId ? uuidToBin(input.templateSetId) : null) : (existing?.template_set_id ?? null);

    await tdb.transaction().execute(async (trx) => {
      await trx
        .insertInto('engagement_care_settings')
        .values({ business_id: uuidToBin(biz.business_id), notes_enabled: nextEnabled, template_set_id: nextTemplate, updated_at: now })
        .onDuplicateKeyUpdate({ notes_enabled: nextEnabled, template_set_id: nextTemplate, updated_at: now })
        .execute();
      const category = matrix.actions['care.settings.manage']?.audit_category ?? 'tenant_admin';
      await record(trx, DOMAIN, {
        category,
        action: 'care.settings.manage',
        result: 'allowed',
        actor: { id: caller.accountId, profile: 'owner' },
        tenantId: caller.tenantId,
        target: { type: 'care_settings', id: biz.business_id },
        ip: meta.ip,
        requestId: meta.requestId,
        correlationId: meta.correlationId,
        details: { notes_enabled: nextEnabled },
      });
    });
    await registerIndices(this.deps.spaces.global, caller.tenantId, biz.business_id);
    return this.resolveEffectiveSettings(caller.tenantId, biz, doc);
  }

  async getConsumerStatus(caller: TeamCaller, consumerId: string, businessId?: string) {
    await this.ensureEnabled(caller.tenantId);
    if (!caller.roles.some((r) => TEAM_ROLES.has(r))) throw new AppError('authz.forbidden', 403);
    const { biz, doc } = await this.loadBusinessAndDoc(caller.tenantId, businessId);
    const settings = await this.resolveEffectiveSettings(caller.tenantId, biz, doc);
    const now = this.now();
    const tdb = this.deps.spaces.tenant(caller.tenantId);
    await expireStaleForPair(tdb, biz.business_id, consumerId, now);
    const latest = await tdb
      .selectFrom('engagement_care_consent')
      .select(['consent_id', 'state', 'expires_at'])
      .where('business_id', '=', uuidToBin(biz.business_id))
      .where('holder_consumer_id', '=', uuidToBin(consumerId))
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    const texts = await allTextsDesc(this.deps.spaces.global);
    const currentVersion = texts[0]?.version ?? '1';
    return {
      business_id: biz.business_id,
      consumer_id: consumerId,
      state: latest?.state ?? null,
      notes_enabled: settings.notes_enabled,
      has_document: settings.has_document,
      text_version: currentVersion,
      request_id: latest?.state === 'requested' ? binToUuid(latest.consent_id) : null,
      expires_at: latest?.expires_at ? latest.expires_at.toISOString() : null,
    };
  }

  async requestConsent(
    caller: TeamCaller,
    input: { readonly consumerId: string; readonly businessId?: string | undefined; readonly channel: 'notice_link' | 'counter_otp' },
    meta: RequestMeta,
  ) {
    await this.ensureEnabled(caller.tenantId);
    if (!caller.roles.some((r) => TEAM_ROLES.has(r))) throw new AppError('authz.forbidden', 403);
    const { biz, doc } = await this.loadBusinessAndDoc(caller.tenantId, input.businessId);
    if (!doc.has_document) throw new AppError('care.document_required', 422);
    const settings = await this.resolveEffectiveSettings(caller.tenantId, biz, doc);
    if (!settings.notes_enabled) throw new AppError('care.notes_disabled', 422);

    const ports = this.deps.ports();
    const consumer = await ports.consumer(input.consumerId, caller.tenantId);
    if (!consumer) throw new AppError('platform.not_found', 404);

    const now = this.now();
    const expiresAt = new Date(now.getTime() + CONSENT_TTL_MS);
    const texts = await allTextsDesc(this.deps.spaces.global);
    const textVersion = texts[0]?.version ?? '1';

    let challengeId: string | null = null;
    let phoneMasked: string | null = null;
    if (input.channel === 'counter_otp') {
      if (!ports.careOtpIssue) throw new Error('careOtpIssue port not configured');
      const otp = await ports.careOtpIssue(caller.tenantId, { consumerId: input.consumerId, ip: meta.ip });
      challengeId = otp.challenge_id;
      phoneMasked = otp.phone_masked;
    }

    const requestId = newId();
    const tdb = this.deps.spaces.tenant(caller.tenantId);
    await tdb.transaction().execute(async (trx) => {
      await expireStaleForPair(trx, biz.business_id, input.consumerId, now);
      await trx
        .insertInto('engagement_care_consent')
        .values({
          consent_id: uuidToBin(requestId),
          business_id: uuidToBin(biz.business_id),
          holder_consumer_id: uuidToBin(input.consumerId),
          state: 'requested',
          text_version: textVersion,
          channel: input.channel,
          challenge_id: challengeId ? uuidToBin(challengeId) : null,
          device_fingerprint: null,
          ip: null,
          requested_at: now,
          expires_at: expiresAt,
          decided_at: null,
          granted_at: null,
          revoked_at: null,
          created_at: now,
        })
        .execute();
      if (input.channel === 'notice_link') {
        await enqueueCareConsentChanged(trx, caller.tenantId, {
          requestId,
          consumerId: input.consumerId,
          businessId: biz.business_id,
          state: 'requested',
          expiresAt,
          channel: 'notice_link',
          actor: { type: 'user', id: caller.accountId },
        });
      }
    });
    await registerIndices(this.deps.spaces.global, caller.tenantId, biz.business_id, input.consumerId);

    return {
      request_id: requestId,
      business_id: biz.business_id,
      consumer_id: input.consumerId,
      state: 'requested' as const,
      channel: input.channel,
      text_version: textVersion,
      expires_at: expiresAt.toISOString(),
      phone_masked: phoneMasked,
    };
  }

  async confirmCounterOtp(caller: TeamCaller, requestId: string, code: string, meta: RequestMeta) {
    await this.ensureEnabled(caller.tenantId);
    if (!caller.roles.some((r) => TEAM_ROLES.has(r))) throw new AppError('authz.forbidden', 403);
    const now = this.now();
    const tdb = this.deps.spaces.tenant(caller.tenantId);
    const row = await tdb
      .selectFrom('engagement_care_consent')
      .selectAll()
      .where('consent_id', '=', uuidToBin(requestId))
      .executeTakeFirst();
    if (!row || row.channel !== 'counter_otp' || row.state !== 'requested' || !row.challenge_id || !row.expires_at || row.expires_at.getTime() <= now.getTime()) {
      throw new AppError('platform.not_found', 404);
    }
    const consumerId = binToUuid(row.holder_consumer_id);
    const businessId = binToUuid(row.business_id);
    const ports = this.deps.ports();
    if (!ports.careOtpVerify) throw new Error('careOtpVerify port not configured');
    const otpVerified = await ports.careOtpVerify(caller.tenantId, { challengeId: binToUuid(row.challenge_id), consumerId, code });
    if (!otpVerified.verified) throw new AppError('identity.otp_invalid', 400);

    await tdb.transaction().execute(async (trx) => {
      const upd = await trx
        .updateTable('engagement_care_consent')
        .set({
          state: 'granted',
          decided_at: now,
          granted_at: now,
          device_fingerprint: truncateUa(meta.userAgent),
          ip: meta.ip,
        })
        .where('consent_id', '=', uuidToBin(requestId))
        .where('state', '=', 'requested')
        .executeTakeFirst();
      if (upd.numUpdatedRows === 0n) throw new AppError('platform.not_found', 404);
      await enqueueCareConsentChanged(trx, caller.tenantId, {
        requestId,
        consumerId,
        businessId,
        state: 'granted',
        channel: 'counter_otp',
        actor: { type: 'user', id: consumerId },
      });
    });

    return {
      consent_id: requestId,
      business_id: businessId,
      state: 'granted' as const,
      text_version: row.text_version,
      channel: 'counter_otp' as const,
      decided_at: now.toISOString(),
      granted_at: now.toISOString(),
      revoked_at: null,
    };
  }

  /** Emite link único na hora do envio pelo `notification` (token nunca vai em evento ou log). */
  async issueSingleUseLink(tenantId: string, requestId: string): Promise<{ token: string; expires_at: string } | null> {
    const check = await this.deps.enabled();
    if (!check(tenantId)) return null;
    const now = this.now();
    const tdb = this.deps.spaces.tenant(tenantId);
    const row = await tdb
      .selectFrom('engagement_care_consent')
      .select(['consent_id', 'business_id', 'holder_consumer_id', 'state', 'expires_at'])
      .where('consent_id', '=', uuidToBin(requestId))
      .where('state', '=', 'requested')
      .executeTakeFirst();
    if (!row || !row.expires_at || row.expires_at.getTime() <= now.getTime()) return null;

    const token = Buffer.concat([uuidToBin(tenantId), randomBytes(16)]).toString('base64url');
    await tdb
      .insertInto('engagement_care_consent_link')
      .values({
        link_id: uuidToBin(newId()),
        consent_id: row.consent_id,
        business_id: row.business_id,
        holder_consumer_id: row.holder_consumer_id,
        token_hash: sha256Hex(token),
        expires_at: row.expires_at,
        used_at: null,
        created_at: now,
      })
      .execute();
    return { token, expires_at: row.expires_at.toISOString() };
  }

  async openLink(token: string) {
    const tenantId = tenantFromToken(token);
    if (!tenantId) return null;
    const check = await this.deps.enabled();
    if (!check(tenantId)) return null;
    const now = this.now();
    const tdb = this.deps.spaces.tenant(tenantId);
    try {
      const row = await tdb
        .selectFrom('engagement_care_consent_link as l')
        .innerJoin('engagement_care_consent as c', 'c.consent_id', 'l.consent_id')
        .select(['c.business_id', 'c.state', 'c.text_version', 'l.expires_at', 'l.used_at'])
        .where('l.token_hash', '=', sha256Hex(token))
        .where('l.used_at', 'is', null)
        .where('l.expires_at', '>', now)
        .where('c.state', '=', 'requested')
        .executeTakeFirst();
      if (!row || row.expires_at.getTime() <= now.getTime()) return null;
      const businessId = binToUuid(row.business_id);
      const { biz, doc } = await this.loadBusinessAndDoc(tenantId, businessId);
      const texts = await allTextsDesc(this.deps.spaces.global);
      const textRow = texts.find((t) => t.version === row.text_version) ?? texts[0];
      const businessName = doc.name || biz.name || 'Estabelecimento';
      return {
        business_id: businessId,
        business_name: businessName,
        person_type: doc.person_type,
        document_formatted: doc.document_formatted,
        state: row.state,
        text_version: row.text_version,
        consent_text: formatConsentBody(textRow?.body ?? '', businessName, doc.document_formatted),
        expires_at: row.expires_at.toISOString(),
      };
    } catch (e) {
      if (UNKNOWN_SCHEMA_CODES.has((e as { code?: string }).code ?? '')) return null;
      throw e;
    }
  }

  async decideByLink(token: string, input: { readonly decision: 'grant' | 'refuse'; readonly textVersion: string }, meta: RequestMeta) {
    const tenantId = tenantFromToken(token);
    if (!tenantId) throw new AppError('care.consent_link_not_found', 404);
    await this.ensureEnabled(tenantId);
    const now = this.now();
    const tdb = this.deps.spaces.tenant(tenantId);
    const hash = sha256Hex(token);

    try {
      return await tdb.transaction().execute(async (trx) => {
        const consumed = await trx
          .updateTable('engagement_care_consent_link')
          .set({ used_at: now })
          .where('token_hash', '=', hash)
          .where('used_at', 'is', null)
          .where('expires_at', '>', now)
          .executeTakeFirst();
        if (consumed.numUpdatedRows === 0n) throw new AppError('care.consent_link_not_found', 404);

        const link = await trx.selectFrom('engagement_care_consent_link').select(['consent_id']).where('token_hash', '=', hash).executeTakeFirstOrThrow();
        const consent = await trx.selectFrom('engagement_care_consent').selectAll().where('consent_id', '=', link.consent_id).forUpdate().executeTakeFirst();
        if (!consent || consent.state !== 'requested' || !consent.expires_at || consent.expires_at.getTime() <= now.getTime()) {
          throw new AppError('care.consent_link_not_found', 404);
        }
        if (input.textVersion !== consent.text_version) throw new AppError('care.consent_text_outdated', 422);

        const nextState: CareConsentState = input.decision === 'grant' ? 'granted' : 'refused';
        const grantedAt = input.decision === 'grant' ? now : null;
        await trx
          .updateTable('engagement_care_consent')
          .set({
            state: nextState,
            channel: 'notice_link',
            decided_at: now,
            granted_at: grantedAt,
            device_fingerprint: truncateUa(meta.userAgent),
            ip: meta.ip,
          })
          .where('consent_id', '=', consent.consent_id)
          .execute();

        const consentId = binToUuid(consent.consent_id);
        const businessId = binToUuid(consent.business_id);
        const consumerId = binToUuid(consent.holder_consumer_id);
        await enqueueCareConsentChanged(trx, tenantId, {
          requestId: consentId,
          consumerId,
          businessId,
          state: nextState,
          channel: 'notice_link',
          actor: { type: 'user', id: consumerId },
        });
        return {
          consent_id: consentId,
          business_id: businessId,
          state: nextState,
          text_version: consent.text_version,
          channel: 'notice_link' as const,
          decided_at: now.toISOString(),
          granted_at: grantedAt ? grantedAt.toISOString() : null,
          revoked_at: null,
        };
      });
    } catch (e) {
      if (UNKNOWN_SCHEMA_CODES.has((e as { code?: string }).code ?? '')) throw new AppError('care.consent_link_not_found', 404);
      throw e;
    }
  }

  async listMyConsents(consumerId: string) {
    const texts = await allTextsDesc(this.deps.spaces.global);
    const currentText = texts[0] ?? { version: '1', title: '', body: '', broadens_use: false };
    const tenantRows = await this.deps.spaces.global
      .selectFrom('engagement_care_consumer_tenant')
      .select('tenant_id')
      .where('consumer_id', '=', uuidToBin(consumerId))
      .execute();

    const enabled = await this.deps.enabled();
    const ports = this.deps.ports();
    const now = this.now();
    const items: {
      business_id: string;
      business_name: string;
      person_type: 'individual' | 'company' | null;
      document_formatted: string | null;
      state: CareConsentState;
      text_version: string;
      consent_text: string;
      requires_reconsent: boolean;
      channel: CareConsentChannel | null;
      requested_at: string | null;
      expires_at: string | null;
      granted_at: string | null;
      revoked_at: string | null;
    }[] = [];

    for (const tr of tenantRows) {
      const tenantId = binToUuid(tr.tenant_id);
      if (!enabled(tenantId)) continue;
      const tdb = this.deps.spaces.tenant(tenantId);
      const rows = await tdb
        .selectFrom('engagement_care_consent')
        .selectAll()
        .where('holder_consumer_id', '=', uuidToBin(consumerId))
        .orderBy('created_at', 'desc')
        .execute();
      const latestByBiz = new Map<string, (typeof rows)[number]>();
      for (const r of rows) {
        const bid = binToUuid(r.business_id);
        if (!latestByBiz.has(bid)) latestByBiz.set(bid, r);
      }
      if (latestByBiz.size === 0) continue;
      const businesses = await ports.businesses(tenantId);
      for (const [bid, r] of latestByBiz) {
        const effectiveState: CareConsentState = r.state === 'requested' && r.expires_at && r.expires_at.getTime() <= now.getTime() ? 'no_answer' : r.state;
        const biz = businesses.find((b) => b.business_id === bid);
        const doc = (await ports.businessDocument?.(tenantId, bid)) ?? {
          business_id: bid,
          name: biz?.name ?? 'Estabelecimento',
          person_type: null,
          document_formatted: null,
          has_document: true,
        };
        const businessName = doc.name || biz?.name || 'Estabelecimento';
        const reconsent = effectiveState === 'granted' && needsReconsent(r.text_version, texts);
        const activeText = reconsent ? currentText : (texts.find((t) => t.version === r.text_version) ?? currentText);
        items.push({
          business_id: bid,
          business_name: businessName,
          person_type: doc.person_type,
          document_formatted: doc.document_formatted,
          state: effectiveState,
          text_version: activeText.version,
          consent_text: formatConsentBody(activeText.body, businessName, doc.document_formatted),
          requires_reconsent: reconsent,
          channel: r.channel,
          requested_at: r.requested_at ? r.requested_at.toISOString() : null,
          expires_at: r.expires_at ? r.expires_at.toISOString() : null,
          granted_at: r.granted_at ? r.granted_at.toISOString() : null,
          revoked_at: r.revoked_at ? r.revoked_at.toISOString() : null,
        });
      }
    }

    return {
      items,
      current_text: {
        version: currentText.version,
        title: currentText.title,
        body: currentText.body,
        broadens_use: Boolean(Number(currentText.broadens_use)),
      },
    };
  }

  async decideAsConsumer(
    consumerId: string,
    businessId: string,
    input: { readonly decision: 'grant' | 'refuse' | 'revoke'; readonly textVersion: string; readonly channel: 'app' | 'web' },
    meta: RequestMeta,
  ) {
    const bizIdx = await this.deps.spaces.global
      .selectFrom('engagement_care_business_tenant')
      .select('tenant_id')
      .where('business_id', '=', uuidToBin(businessId))
      .executeTakeFirst();
    if (!bizIdx) throw new AppError('platform.not_found', 404);
    const tenantId = binToUuid(bizIdx.tenant_id);
    await this.ensureEnabled(tenantId);

    const texts = await allTextsDesc(this.deps.spaces.global);
    const current = texts[0];
    if (input.decision === 'grant' && current && input.textVersion !== current.version) {
      throw new AppError('care.consent_text_outdated', 422);
    }
    if (input.decision === 'grant') {
      const { doc } = await this.loadBusinessAndDoc(tenantId, businessId);
      if (!doc.has_document) throw new AppError('care.document_required', 422);
    }

    const now = this.now();
    const consentId = newId();
    const nextState: CareConsentState = input.decision === 'grant' ? 'granted' : input.decision === 'revoke' ? 'revoked' : 'refused';
    const grantedAt = input.decision === 'grant' ? now : null;
    const revokedAt = input.decision === 'revoke' ? now : null;
    const tdb = this.deps.spaces.tenant(tenantId);

    await tdb.transaction().execute(async (trx) => {
      await trx
        .updateTable('engagement_care_consent_link')
        .set({ used_at: now })
        .where('business_id', '=', uuidToBin(businessId))
        .where('holder_consumer_id', '=', uuidToBin(consumerId))
        .where('used_at', 'is', null)
        .execute();
      await trx
        .insertInto('engagement_care_consent')
        .values({
          consent_id: uuidToBin(consentId),
          business_id: uuidToBin(businessId),
          holder_consumer_id: uuidToBin(consumerId),
          state: nextState,
          text_version: input.textVersion,
          channel: input.channel,
          challenge_id: null,
          device_fingerprint: truncateUa(meta.userAgent),
          ip: meta.ip,
          requested_at: null,
          expires_at: null,
          decided_at: now,
          granted_at: grantedAt,
          revoked_at: revokedAt,
          created_at: now,
        })
        .execute();
      await enqueueCareConsentChanged(trx, tenantId, {
        requestId: consentId,
        consumerId,
        businessId,
        state: nextState,
        channel: input.channel,
        actor: { type: 'user', id: consumerId },
      });
    });
    await registerIndices(this.deps.spaces.global, tenantId, businessId, consumerId);

    return {
      consent_id: consentId,
      business_id: businessId,
      state: nextState,
      text_version: input.textVersion,
      channel: input.channel,
      decided_at: now.toISOString(),
      granted_at: grantedAt ? grantedAt.toISOString() : null,
      revoked_at: revokedAt ? revokedAt.toISOString() : null,
    };
  }

  /** Portão obrigatório antes de qualquer escrita de anotação ou alerta (REQ-ANO-003, SC-001). */
  async requireGranted(tenantId: string, businessId: string, consumerId: string): Promise<{ consent_id: string; state: 'granted'; text_version: string }> {
    const tdb = this.deps.spaces.tenant(tenantId);
    const latest = await tdb
      .selectFrom('engagement_care_consent')
      .select(['consent_id', 'state', 'text_version'])
      .where('business_id', '=', uuidToBin(businessId))
      .where('holder_consumer_id', '=', uuidToBin(consumerId))
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (!latest || latest.state !== 'granted') throw new AppError('care.consent_required', 403);
    const texts = await allTextsDesc(this.deps.spaces.global);
    if (needsReconsent(latest.text_version, texts)) throw new AppError('care.consent_required', 403);
    return { consent_id: binToUuid(latest.consent_id), state: 'granted', text_version: latest.text_version };
  }
}

/** Disparo automático ao confirmar o primeiro agendamento do consumidor num negócio com anotações ligadas. */
export async function maybeRequestConsentOnConfirmed(
  spaces: EngagementSpaces,
  input: { readonly tenantId: string; readonly businessId: string; readonly consumerId: string; readonly now: Date },
  opts: { readonly enabled: Enabled; readonly ports: EngagementPorts },
): Promise<boolean> {
  if (!opts.enabled(input.tenantId)) return false;
  const businesses = await opts.ports.businesses(input.tenantId);
  const biz = businesses.find((b) => b.business_id === input.businessId);
  if (!biz) return false;
  const doc = (await opts.ports.businessDocument?.(input.tenantId, input.businessId)) ?? {
    business_id: input.businessId,
    name: biz.name ?? 'Estabelecimento',
    person_type: 'company' as const,
    document_formatted: 'documento informado',
    has_document: true,
  };
  if (!doc.has_document) return false;

  const tdb = spaces.tenant(input.tenantId);
  const settings = await tdb
    .selectFrom('engagement_care_settings')
    .select('notes_enabled')
    .where('business_id', '=', uuidToBin(input.businessId))
    .executeTakeFirst();
  const notesEnabled = settings ? Boolean(Number(settings.notes_enabled)) : Boolean(biz.health_restrictions);
  if (!notesEnabled) return false;

  const existing = await tdb
    .selectFrom('engagement_care_consent')
    .select('consent_id')
    .where('business_id', '=', uuidToBin(input.businessId))
    .where('holder_consumer_id', '=', uuidToBin(input.consumerId))
    .limit(1)
    .executeTakeFirst();
  if (existing) return false;

  const texts = await allTextsDesc(spaces.global);
  const textVersion = texts[0]?.version ?? '1';
  const requestId = newId();
  const expiresAt = new Date(input.now.getTime() + CONSENT_TTL_MS);

  await tdb.transaction().execute(async (trx) => {
    await trx
      .insertInto('engagement_care_consent')
      .values({
        consent_id: uuidToBin(requestId),
        business_id: uuidToBin(input.businessId),
        holder_consumer_id: uuidToBin(input.consumerId),
        state: 'requested',
        text_version: textVersion,
        channel: 'notice_link',
        challenge_id: null,
        device_fingerprint: null,
        ip: null,
        requested_at: input.now,
        expires_at: expiresAt,
        decided_at: null,
        granted_at: null,
        revoked_at: null,
        created_at: input.now,
      })
      .execute();
    await enqueueCareConsentChanged(trx, input.tenantId, {
      requestId,
      consumerId: input.consumerId,
      businessId: input.businessId,
      state: 'requested',
      expiresAt,
      channel: 'notice_link',
    });
  });
  await registerIndices(spaces.global, input.tenantId, input.businessId, input.consumerId);
  return true;
}

/** Transiciona pedidos pendentes vencidos há >= 7 dias para `no_answer` (D73). */
export async function expirePendingCareConsents(spaces: EngagementSpaces, now: Date = new Date()): Promise<number> {
  const tenants = await listTenantIds(spaces.global);
  let total = 0;
  for (const tenantId of tenants) {
    try {
      const r = await spaces
        .tenant(tenantId)
        .updateTable('engagement_care_consent')
        .set({ state: 'no_answer' })
        .where('state', '=', 'requested')
        .where('expires_at', '<=', now)
        .executeTakeFirst();
      total += Number(r.numUpdatedRows ?? 0n);
    } catch (err) {
      if (!UNKNOWN_SCHEMA_CODES.has((err as { code?: string }).code ?? '')) {
        log.warn({ err, tenant_id: tenantId }, 'falha ao expirar pedidos de consentimento');
      }
    }
  }
  return total;
}

export function expirePendingCareConsentsJob(deps: { readonly spaces: () => EngagementSpaces; readonly now?: () => Date }) {
  return {
    name: 'engagement.care_consent_expire',
    everyMs: 10 * 60_000,
    run: () => expirePendingCareConsents(deps.spaces(), deps.now?.() ?? new Date()),
  };
}
