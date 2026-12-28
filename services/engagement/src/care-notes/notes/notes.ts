import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { EngagementPorts } from '../../clients/ports.ts';
import type { ProfessionalNamePort } from '../../clients/workforce.ts';
import type { CareNoteState, EngagementTenantDb } from '../../db.ts';
import type { TeamCaller } from '../../http/caller.ts';
import type { Enabled } from '../../release-flag.ts';
import { type EngagementSpaces } from '../../tenant-db.ts';
import { auditCareNoteAccess, canReadCareNote, tenantDbAccessDeps, type CareAccessCaller } from '../access/access.ts';
import type { CareConsentService, RequestMeta } from '../consent/consent.ts';
import { careNotesKekFromConfig, createRecordKey, openRecordKey, openWithDek, sealWithDek } from '../crypto.ts';
import { enqueueCareNoteChanged } from '../events.ts';
import { MAX_CARE_NOTE_PHOTOS, sanitizeAndEncryptPhoto } from '../photos/photos.ts';
import { listTemplatesForVertical } from './templates.ts';

/** Janela para criar anotação após `CONCLUIDO`: 7 dias (spec 020 US2, REQ-ANO-011). */
export const NOTE_WRITE_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** Janela para editar anotação criando versão: 24 horas (spec 020 US2, REQ-ANO-013). */
export const NOTE_EDIT_WINDOW_MS = 24 * 60 * 60_000;
export const NOTE_MAX_BODY_LEN = 5000;

export const NOTE_BODY_AAD = 'engagement_care_note.body';
export const NOTE_VERSION_BODY_AAD = 'engagement_care_note_version.body';
export const NOTE_ADDENDUM_BODY_AAD = 'engagement_care_note_addendum.body';

export interface CareNotePhotoView {
  readonly photo_id: string;
  readonly position: number;
  readonly content_type: string;
}

export interface CareNoteAddendumView {
  readonly addendum_id: string;
  readonly note_id: string;
  readonly author_id: string;
  readonly author_name?: string | null;
  readonly body: string;
  readonly created_at: string;
}

export interface CareNoteView {
  readonly note_id: string;
  readonly business_id: string;
  readonly branch_id: string;
  readonly appointment_id: string;
  readonly holder_consumer_id: string;
  readonly author_professional_id: string;
  /** Só nas listas. A anotação aparece mesmo sem o nome. */
  readonly author_name?: string | null;
  /** Só na lista da equipe. */
  readonly is_author?: boolean;
  readonly item_id?: string | null;
  readonly template_id: string | null;
  readonly state: CareNoteState;
  readonly body: string;
  readonly version_count: number;
  readonly saved_at: string;
  readonly editable_until: string;
  readonly photos: readonly CareNotePhotoView[];
  readonly addenda: readonly CareNoteAddendumView[];
}

export interface CareNotesDeps {
  readonly spaces: EngagementSpaces;
  readonly consent: CareConsentService;
  readonly enabled: () => Promise<Enabled>;
  readonly ports: () => EngagementPorts;
  readonly names?: (() => ProfessionalNamePort) | undefined;
  readonly kek?: (() => Buffer) | undefined;
  readonly now?: (() => Date) | undefined;
}

function callerToAccess(caller: TeamCaller): CareAccessCaller {
  return {
    kind: caller.actorKind ?? 'staff',
    accountId: caller.accountId,
    tenantId: caller.tenantId,
    roles: caller.roles,
    grants: caller.grants,
    professionalId: caller.professionalId ?? null,
    branchScope: caller.branchScope,
  };
}

/** O Colaborador só escreve no próprio atendimento (spec 020, Permissões); o Proprietário, em qualquer um. */
function assertAttends(caller: TeamCaller, professionalId: Buffer | null): void {
  if (caller.roles.includes('owner')) return;
  if (!caller.professionalId || !professionalId || binToUuid(professionalId) !== caller.professionalId) throw new AppError('authz.forbidden', 403);
}

function effectiveState(state: CareNoteState, editableUntil: Date, now: Date): CareNoteState {
  if (state === 'saved' && now.getTime() > editableUntil.getTime()) return 'closed';
  return state;
}

export class CareNotesService {
  private readonly deps: CareNotesDeps;

  constructor(deps: CareNotesDeps) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private kek(): Buffer {
    return this.deps.kek ? this.deps.kek() : careNotesKekFromConfig();
  }

  private async ensureEnabled(tenantId: string): Promise<void> {
    const check = await this.deps.enabled();
    if (!check(tenantId)) throw new AppError('platform.not_found', 404);
  }

  private async assertNotesEnabled(tenantId: string, businessId: string): Promise<void> {
    const businesses = await this.deps.ports().businesses(tenantId);
    const biz = businesses.find((b) => b.business_id === businessId);
    if (!biz) throw new AppError('platform.not_found', 404);
    const tdb = this.deps.spaces.tenant(tenantId);
    const row = await tdb
      .selectFrom('engagement_care_settings')
      .select('notes_enabled')
      .where('business_id', '=', uuidToBin(businessId))
      .executeTakeFirst();
    const enabled = row ? Boolean(Number(row.notes_enabled)) : Boolean(biz.health_restrictions);
    if (!enabled) throw new AppError('care.notes_disabled', 403);
  }

  async listTemplates(caller: TeamCaller, businessId?: string) {
    await this.ensureEnabled(caller.tenantId);
    if (caller.actorKind === 'support' || caller.roles.includes('support') || caller.roles.includes('sre')) {
      throw new AppError('authz.forbidden', 403);
    }
    const businesses = await this.deps.ports().businesses(caller.tenantId);
    const biz = businessId ? businesses.find((b) => b.business_id === businessId) : businesses[0];
    if (!biz) throw new AppError('platform.not_found', 404);
    return { items: listTemplatesForVertical(Boolean(biz.health_restrictions)) };
  }

  private async loadDek(tdb: Kysely<EngagementTenantDb>, keyRef: Buffer): Promise<Buffer> {
    const keyRow = await tdb
      .selectFrom('engagement_care_note_key')
      .select('wrapped_dek')
      .where('key_ref', '=', keyRef)
      .executeTakeFirst();
    if (!keyRow) throw new AppError('platform.not_found', 404);
    return openRecordKey(this.kek(), keyRow.wrapped_dek);
  }

  /** Nome público de quem escreveu, uma consulta por pessoa; sem resposta da equipe, fica nulo. */
  private authorNames(tenantId: string): (professionalId: string) => Promise<string | null> {
    const seen = new Map<string, Promise<string | null>>();
    return (professionalId) => {
      const known = seen.get(professionalId);
      if (known) return known;
      const found = (async () => (await this.deps.names?.().professionalName(tenantId, professionalId)) ?? null)().catch(() => null);
      seen.set(professionalId, found);
      return found;
    };
  }

  private async signedNote(
    tdb: Kysely<EngagementTenantDb>,
    row: Parameters<CareNotesService['hydrateNote']>[1] & { author_account_id: Buffer },
    now: Date,
    nameOf: (professionalId: string) => Promise<string | null>,
  ): Promise<CareNoteView> {
    const [note, name] = await Promise.all([this.hydrateNote(tdb, row, now), nameOf(binToUuid(row.author_professional_id))]);
    const author = binToUuid(row.author_account_id);
    return { ...note, author_name: name, addenda: note.addenda.map((a) => ({ ...a, author_name: a.author_id === author ? name : null })) };
  }

  private async hydrateNote(
    tdb: Kysely<EngagementTenantDb>,
    row: {
      note_id: Buffer;
      business_id: Buffer;
      branch_id: Buffer;
      appointment_id: Buffer;
      holder_consumer_id: Buffer;
      author_professional_id: Buffer;
      template_id: string | null;
      state: CareNoteState;
      body: string;
      version_count: number;
      saved_at: Date;
      editable_until: Date;
      key_ref: Buffer;
    },
    now: Date,
  ): Promise<CareNoteView> {
    const dek = await this.loadDek(tdb, row.key_ref);
    const [photos, addenda] = await Promise.all([
      tdb
        .selectFrom('engagement_care_note_photo')
        .select(['photo_id', 'position', 'content_type'])
        .where('note_id', '=', row.note_id)
        .orderBy('position', 'asc')
        .execute(),
      tdb
        .selectFrom('engagement_care_note_addendum')
        .select(['addendum_id', 'note_id', 'author_id', 'body', 'created_at'])
        .where('note_id', '=', row.note_id)
        .orderBy('created_at', 'asc')
        .execute(),
    ]);

    return {
      note_id: binToUuid(row.note_id),
      business_id: binToUuid(row.business_id),
      branch_id: binToUuid(row.branch_id),
      appointment_id: binToUuid(row.appointment_id),
      holder_consumer_id: binToUuid(row.holder_consumer_id),
      author_professional_id: binToUuid(row.author_professional_id),
      template_id: row.template_id,
      state: effectiveState(row.state, row.editable_until, now),
      body: openWithDek(dek, row.body, NOTE_BODY_AAD),
      version_count: Number(row.version_count),
      saved_at: row.saved_at.toISOString(),
      editable_until: row.editable_until.toISOString(),
      photos: photos.map((p) => ({
        photo_id: binToUuid(p.photo_id),
        position: Number(p.position ?? 1),
        content_type: p.content_type,
      })),
      addenda: addenda.map((a) => ({
        addendum_id: binToUuid(a.addendum_id),
        note_id: binToUuid(a.note_id),
        author_id: binToUuid(a.author_id),
        body: openWithDek(dek, a.body, NOTE_ADDENDUM_BODY_AAD),
        created_at: a.created_at.toISOString(),
      })),
    };
  }

  private async loadEligibleAppointment(tenantId: string, appointmentId: string, now: Date) {
    const tdb = this.deps.spaces.tenant(tenantId);
    const appt = await tdb
      .selectFrom('engagement_appointment_ref')
      .selectAll()
      .where('appointment_id', '=', uuidToBin(appointmentId))
      .executeTakeFirst();
    if (!appt) throw new AppError('platform.not_found', 404);

    if (appt.state === 'EM_ATENDIMENTO') return appt;
    if (appt.state === 'CONCLUIDO') {
      const doneAt = appt.completed_at ?? appt.last_event_at;
      if (now.getTime() - doneAt.getTime() > NOTE_WRITE_WINDOW_MS) {
        throw new AppError('care.window_closed', 409);
      }
      return appt;
    }
    throw new AppError('care.appointment_not_eligible', 409);
  }

  async uploadPhoto(
    caller: TeamCaller,
    appointmentId: string,
    input: { readonly rawBytes: Buffer },
    meta: RequestMeta,
  ) {
    await this.ensureEnabled(caller.tenantId);
    if (caller.actorKind === 'support' || caller.roles.includes('support') || caller.roles.includes('sre')) {
      throw new AppError('authz.forbidden', 403);
    }
    if (!caller.roles.includes('professional') && !caller.roles.includes('owner')) {
      throw new AppError('authz.forbidden', 403);
    }
    const now = this.now();
    const appt = await this.loadEligibleAppointment(caller.tenantId, appointmentId, now);
    assertAttends(caller, appt.professional_id);
    const businessId = binToUuid(appt.business_id);
    const consumerId = binToUuid(appt.consumer_id);

    await this.assertNotesEnabled(caller.tenantId, businessId);
    await this.deps.consent.requireGranted(caller.tenantId, businessId, consumerId);

    const tdb = this.deps.spaces.tenant(caller.tenantId);
    const existingCount = await tdb
      .selectFrom('engagement_care_note_photo')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('appointment_id', '=', uuidToBin(appointmentId))
      .executeTakeFirst();
    if (Number(existingCount?.n ?? 0) >= MAX_CARE_NOTE_PHOTOS) {
      throw new AppError('care.photo_limit_reached', 409);
    }

    const photoId = newId();
    const recKey = createRecordKey(this.kek());
    const encrypted = await sanitizeAndEncryptPhoto(input.rawBytes, recKey.dek);
    const objectRef = sealWithDek(recKey.dek, `care-photos/${caller.tenantId}/${photoId}`, 'engagement_care_note_photo.object_ref');

    await tdb.transaction().execute(async (trx) => {
      await trx
        .insertInto('engagement_care_note_key')
        .values({ key_ref: uuidToBin(recKey.keyRef), wrapped_dek: recKey.wrappedDek, created_at: now })
        .execute();
      await trx
        .insertInto('engagement_care_note_photo')
        .values({
          photo_id: uuidToBin(photoId),
          note_id: null,
          appointment_id: uuidToBin(appointmentId),
          business_id: uuidToBin(businessId),
          holder_consumer_id: uuidToBin(consumerId),
          author_account_id: uuidToBin(caller.accountId),
          key_ref: uuidToBin(recKey.keyRef),
          object_ref: objectRef,
          content_type: encrypted.contentType,
          position: null,
          cipher_bytes: encrypted.cipherBytes,
          created_at: now,
        })
        .execute();
      await auditCareNoteAccess(trx, {
        action: 'care_note.write',
        result: 'allowed',
        actorId: caller.accountId,
        actorProfile: caller.roles[0] ?? 'professional',
        tenantId: caller.tenantId,
        targetId: photoId,
        meta,
        operation: 'photo_upload',
      });
    });

    return { photo_id: photoId, content_type: encrypted.contentType };
  }

  async createNote(
    caller: TeamCaller,
    appointmentId: string,
    input: {
      readonly body: string;
      readonly templateId?: string | null | undefined;
      readonly photoUploadIds?: readonly string[] | undefined;
    },
    meta: RequestMeta,
  ): Promise<CareNoteView> {
    await this.ensureEnabled(caller.tenantId);
    if (caller.actorKind === 'support' || caller.roles.includes('support') || caller.roles.includes('sre')) {
      throw new AppError('authz.forbidden', 403);
    }
    if (!caller.roles.includes('professional') && !caller.roles.includes('owner')) {
      throw new AppError('authz.forbidden', 403);
    }
    if (input.body.length === 0 || input.body.length > NOTE_MAX_BODY_LEN) {
      throw new AppError('platform.validation_error', 422);
    }
    const photoIds = input.photoUploadIds ?? [];
    if (photoIds.length > MAX_CARE_NOTE_PHOTOS) {
      throw new AppError('care.photo_limit_reached', 409);
    }

    const now = this.now();
    const appt = await this.loadEligibleAppointment(caller.tenantId, appointmentId, now);
    assertAttends(caller, appt.professional_id);
    const businessId = binToUuid(appt.business_id);
    const branchId = binToUuid(appt.branch_id);
    const consumerId = binToUuid(appt.consumer_id);

    await this.assertNotesEnabled(caller.tenantId, businessId);
    await this.deps.consent.requireGranted(caller.tenantId, businessId, consumerId);

    const noteId = newId();
    const recKey = createRecordKey(this.kek());
    const sealedBody = sealWithDek(recKey.dek, input.body, NOTE_BODY_AAD);
    const sealedVersionBody = sealWithDek(recKey.dek, input.body, NOTE_VERSION_BODY_AAD);
    const editableUntil = new Date(now.getTime() + NOTE_EDIT_WINDOW_MS);
    const authorProId = appt.professional_id ? binToUuid(appt.professional_id) : caller.accountId;

    const tdb = this.deps.spaces.tenant(caller.tenantId);
    await tdb.transaction().execute(async (trx) => {
      await trx
        .insertInto('engagement_care_note_key')
        .values({ key_ref: uuidToBin(recKey.keyRef), wrapped_dek: recKey.wrappedDek, created_at: now })
        .execute();
      await trx
        .insertInto('engagement_care_note')
        .values({
          note_id: uuidToBin(noteId),
          business_id: uuidToBin(businessId),
          branch_id: uuidToBin(branchId),
          subject_person_id: uuidToBin(consumerId),
          holder_consumer_id: uuidToBin(consumerId),
          appointment_id: uuidToBin(appointmentId),
          author_professional_id: uuidToBin(authorProId),
          author_account_id: uuidToBin(caller.accountId),
          template_id: input.templateId ?? null,
          body: sealedBody,
          state: 'saved',
          version_count: 1,
          saved_at: now,
          editable_until: editableUntil,
          key_ref: uuidToBin(recKey.keyRef),
          created_at: now,
          updated_at: now,
        })
        .execute();
      await trx
        .insertInto('engagement_care_note_version')
        .values({
          version_id: uuidToBin(newId()),
          note_id: uuidToBin(noteId),
          version_num: 1,
          body: sealedVersionBody,
          author_id: uuidToBin(caller.accountId),
          created_at: now,
        })
        .execute();

      for (let i = 0; i < photoIds.length; i++) {
        const pid = photoIds[i]!;
        const upd = await trx
          .updateTable('engagement_care_note_photo')
          .set({ note_id: uuidToBin(noteId), position: i + 1 })
          .where('photo_id', '=', uuidToBin(pid))
          .where('appointment_id', '=', uuidToBin(appointmentId))
          .where('note_id', 'is', null)
          .executeTakeFirst();
        if (upd.numUpdatedRows === 0n) {
          throw new AppError('platform.not_found', 404);
        }
      }

      await enqueueCareNoteChanged(trx, caller.tenantId, {
        noteId,
        businessId,
        consumerId,
        appointmentId,
        action: 'created',
        actor: { type: 'user', id: caller.accountId },
      });
      await auditCareNoteAccess(trx, {
        action: 'care_note.write',
        result: 'allowed',
        actorId: caller.accountId,
        actorProfile: caller.roles[0] ?? 'professional',
        tenantId: caller.tenantId,
        targetId: noteId,
        meta,
        operation: 'create',
      });
    }).catch((err: unknown) => {
      // Uma anotação por colaborador em cada atendimento (ux_ecn_appt_author); a segunda vira edição ou adendo.
      if ((err as { code?: string }).code === 'ER_DUP_ENTRY') throw new AppError('care.note_exists', 409);
      throw err;
    });

    const row = await tdb
      .selectFrom('engagement_care_note')
      .selectAll()
      .where('note_id', '=', uuidToBin(noteId))
      .executeTakeFirstOrThrow();
    return this.hydrateNote(tdb, row, now);
  }

  async editNote(caller: TeamCaller, noteId: string, input: { readonly body: string }, meta: RequestMeta): Promise<CareNoteView> {
    await this.ensureEnabled(caller.tenantId);
    if (caller.actorKind === 'support' || caller.roles.includes('support') || caller.roles.includes('sre')) {
      throw new AppError('authz.forbidden', 403);
    }
    if (input.body.length === 0 || input.body.length > NOTE_MAX_BODY_LEN) {
      throw new AppError('platform.validation_error', 422);
    }
    const now = this.now();
    const tdb = this.deps.spaces.tenant(caller.tenantId);
    const row = await tdb
      .selectFrom('engagement_care_note')
      .selectAll()
      .where('note_id', '=', uuidToBin(noteId))
      .executeTakeFirst();
    if (!row) throw new AppError('platform.not_found', 404);

    const businessId = binToUuid(row.business_id);
    const consumerId = binToUuid(row.holder_consumer_id);
    await this.deps.consent.requireGranted(caller.tenantId, businessId, consumerId);

    const isAuthor = binToUuid(row.author_account_id) === caller.accountId;
    if (!isAuthor && !caller.roles.includes('owner')) {
      throw new AppError('care.not_note_author', 403);
    }
    if (effectiveState(row.state, row.editable_until, now) === 'closed') {
      throw new AppError('care.note_closed', 409);
    }

    const dek = await this.loadDek(tdb, row.key_ref);
    const nextVersion = Number(row.version_count) + 1;
    const sealedBody = sealWithDek(dek, input.body, NOTE_BODY_AAD);
    const sealedVersionBody = sealWithDek(dek, input.body, NOTE_VERSION_BODY_AAD);

    await tdb.transaction().execute(async (trx) => {
      await trx
        .updateTable('engagement_care_note')
        .set({ body: sealedBody, version_count: nextVersion, updated_at: now })
        .where('note_id', '=', row.note_id)
        .execute();
      await trx
        .insertInto('engagement_care_note_version')
        .values({
          version_id: uuidToBin(newId()),
          note_id: row.note_id,
          version_num: nextVersion,
          body: sealedVersionBody,
          author_id: uuidToBin(caller.accountId),
          created_at: now,
        })
        .execute();
      await enqueueCareNoteChanged(trx, caller.tenantId, {
        noteId,
        businessId,
        consumerId,
        appointmentId: binToUuid(row.appointment_id),
        action: 'edited',
        actor: { type: 'user', id: caller.accountId },
      });
      await auditCareNoteAccess(trx, {
        action: 'care_note.write',
        result: 'allowed',
        actorId: caller.accountId,
        actorProfile: caller.roles[0] ?? 'professional',
        tenantId: caller.tenantId,
        targetId: noteId,
        meta,
        operation: 'edit',
      });
    });

    const updated = await tdb
      .selectFrom('engagement_care_note')
      .selectAll()
      .where('note_id', '=', row.note_id)
      .executeTakeFirstOrThrow();
    return this.hydrateNote(tdb, updated, now);
  }

  async addAddendum(caller: TeamCaller, noteId: string, input: { readonly body: string }, meta: RequestMeta): Promise<CareNoteAddendumView> {
    await this.ensureEnabled(caller.tenantId);
    if (caller.actorKind === 'support' || caller.roles.includes('support') || caller.roles.includes('sre')) {
      throw new AppError('authz.forbidden', 403);
    }
    if (input.body.length === 0 || input.body.length > NOTE_MAX_BODY_LEN) {
      throw new AppError('platform.validation_error', 422);
    }
    const now = this.now();
    const tdb = this.deps.spaces.tenant(caller.tenantId);
    const row = await tdb
      .selectFrom('engagement_care_note')
      .selectAll()
      .where('note_id', '=', uuidToBin(noteId))
      .executeTakeFirst();
    if (!row) throw new AppError('platform.not_found', 404);

    const businessId = binToUuid(row.business_id);
    const consumerId = binToUuid(row.holder_consumer_id);
    await this.deps.consent.requireGranted(caller.tenantId, businessId, consumerId);

    const allowed = await canReadCareNote(
      callerToAccess(caller),
      {
        noteId,
        businessId,
        branchId: binToUuid(row.branch_id),
        holderConsumerId: consumerId,
        authorAccountId: binToUuid(row.author_account_id),
        authorProfessionalId: binToUuid(row.author_professional_id),
      },
      tenantDbAccessDeps(tdb, this.deps.now),
    );
    if (!allowed) throw new AppError('care.read_forbidden', 403);

    const dek = await this.loadDek(tdb, row.key_ref);
    const addendumId = newId();
    const sealed = sealWithDek(dek, input.body, NOTE_ADDENDUM_BODY_AAD);

    await tdb.transaction().execute(async (trx) => {
      await trx
        .insertInto('engagement_care_note_addendum')
        .values({
          addendum_id: uuidToBin(addendumId),
          note_id: row.note_id,
          author_id: uuidToBin(caller.accountId),
          body: sealed,
          created_at: now,
        })
        .execute();
      await enqueueCareNoteChanged(trx, caller.tenantId, {
        noteId,
        businessId,
        consumerId,
        appointmentId: binToUuid(row.appointment_id),
        action: 'addendum_added',
        actor: { type: 'user', id: caller.accountId },
      });
      await auditCareNoteAccess(trx, {
        action: 'care_note.write',
        result: 'allowed',
        actorId: caller.accountId,
        actorProfile: caller.roles[0] ?? 'professional',
        tenantId: caller.tenantId,
        targetId: addendumId,
        meta,
        operation: 'addendum_create',
      });
    });

    return {
      addendum_id: addendumId,
      note_id: noteId,
      author_id: caller.accountId,
      body: input.body,
      created_at: now.toISOString(),
    };
  }

  /** Toda leitura da equipe passa por `access.ts` e grava auditoria sem conteúdo (REQ-ANO-032). */
  async listConsumerNotes(caller: TeamCaller, consumerId: string, businessId: string | undefined, meta: RequestMeta) {
    await this.ensureEnabled(caller.tenantId);
    const now = this.now();
    const tdb = this.deps.spaces.tenant(caller.tenantId);
    const accessDeps = tenantDbAccessDeps(tdb, this.deps.now);
    const accessCaller = callerToAccess(caller);

    if (caller.actorKind === 'support' || caller.roles.includes('support') || caller.roles.includes('sre') || !caller.roles.some((r) => ['owner', 'manager', 'professional'].includes(r))) {
      await auditCareNoteAccess(tdb, {
        action: 'care_note.read',
        result: 'denied',
        actorId: caller.accountId,
        actorProfile: caller.roles[0] ?? 'support',
        tenantId: caller.tenantId,
        targetId: consumerId,
        meta,
        operation: 'list_consumer_notes',
      });
      throw new AppError('care.read_forbidden', 403);
    }

    let query = tdb
      .selectFrom('engagement_care_note')
      .selectAll()
      .where('holder_consumer_id', '=', uuidToBin(consumerId))
      .orderBy('saved_at', 'desc');
    if (businessId) {
      query = query.where('business_id', '=', uuidToBin(businessId));
    }
    const rows = await query.execute();

    const visible: CareNoteView[] = [];
    const nameOf = this.authorNames(caller.tenantId);
    for (const row of rows) {
      const noteId = binToUuid(row.note_id);
      const allowed = await canReadCareNote(
        accessCaller,
        {
          noteId,
          businessId: binToUuid(row.business_id),
          branchId: binToUuid(row.branch_id),
          holderConsumerId: consumerId,
          authorAccountId: binToUuid(row.author_account_id),
          authorProfessionalId: binToUuid(row.author_professional_id),
        },
        accessDeps,
      );
      await auditCareNoteAccess(tdb, {
        action: 'care_note.read',
        result: allowed ? 'allowed' : 'denied',
        actorId: caller.accountId,
        actorProfile: caller.roles[0] ?? 'staff',
        tenantId: caller.tenantId,
        targetId: noteId,
        meta,
        operation: 'read',
      });
      if (allowed) {
        const ref = await tdb.selectFrom('engagement_appointment_ref').select('item_id').where('appointment_id', '=', row.appointment_id).executeTakeFirst();
        visible.push({
          ...(await this.signedNote(tdb, row, now, nameOf)),
          is_author: binToUuid(row.author_account_id) === caller.accountId,
          item_id: ref?.item_id ? binToUuid(ref.item_id) : null,
        });
      }
    }

    return { items: visible };
  }

  /** Toda leitura do consumidor passa por `access.ts` e grava auditoria sem conteúdo. */
  async listMyNotes(consumerId: string, businessId: string | undefined, meta: RequestMeta) {
    const enabled = await this.deps.enabled();
    const now = this.now();
    const tenantRows = await this.deps.spaces.global
      .selectFrom('engagement_care_consumer_tenant')
      .select('tenant_id')
      .where('consumer_id', '=', uuidToBin(consumerId))
      .execute();

    const items: CareNoteView[] = [];
    for (const tr of tenantRows) {
      const tenantId = binToUuid(tr.tenant_id);
      if (!enabled(tenantId)) continue;
      const tdb = this.deps.spaces.tenant(tenantId);
      const nameOf = this.authorNames(tenantId);
      const accessDeps = tenantDbAccessDeps(tdb, this.deps.now);
      let query = tdb
        .selectFrom('engagement_care_note')
        .selectAll()
        .where('holder_consumer_id', '=', uuidToBin(consumerId))
        .orderBy('saved_at', 'desc');
      if (businessId) {
        query = query.where('business_id', '=', uuidToBin(businessId));
      }
      const rows = await query.execute();
      for (const row of rows) {
        const noteId = binToUuid(row.note_id);
        const allowed = await canReadCareNote(
          {
            kind: 'consumer',
            accountId: consumerId,
            tenantId,
            roles: ['consumer'],
          },
          {
            noteId,
            businessId: binToUuid(row.business_id),
            holderConsumerId: consumerId,
            authorAccountId: binToUuid(row.author_account_id),
            authorProfessionalId: binToUuid(row.author_professional_id),
          },
          accessDeps,
        );
        await auditCareNoteAccess(tdb, {
          action: 'consumer.care_note.read',
          result: allowed ? 'allowed' : 'denied',
          actorId: consumerId,
          actorProfile: 'consumer',
          tenantId,
          targetId: noteId,
          meta,
          operation: 'read',
        });
        if (allowed) {
          items.push(await this.signedNote(tdb, row, now, nameOf));
        }
      }
    }

    return { items };
  }
}
