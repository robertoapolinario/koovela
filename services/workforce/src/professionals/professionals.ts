import type { Kysely, Transaction } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { money, type Money } from '@koovela/platform-money';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { auditAction, forbidden, isManager, isOwner, notFound, publishEvent, reachesBranch, type Caller } from '../context.ts';
import type { EngagementKind, RecipientState, WorkforceTenantDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { actorUuid, recordWorkforceAudit } from '../events.ts';
import { centsOf, moneyToJson, type JsonMoney } from '../money.ts';
import type { WorkforcePorts } from '../ports.ts';
import { addDaysIso, localDateOf, localDateTimeToUtc } from '../tz.ts';
import { uuidV5 } from '../uuid-v5.ts';

export function overrideVersionId(input: {
  readonly professionalId: string;
  readonly itemKind: 'service' | 'combo';
  readonly itemId: string;
  readonly durationMin: number | null;
  readonly priceCents: bigint | string | null;
  readonly validFrom: Date | string;
}): string | null {
  if (input.durationMin === null && input.priceCents === null) return null;
  return uuidV5(
    `override:${input.professionalId}:${input.itemKind}:${input.itemId}:${new Date(input.validFrom).toISOString()}:${input.durationMin ?? ''}:${input.priceCents ?? ''}`,
  );
}

/**
 * Cadastro de colaboradores, vínculos de trabalho, serviços habilitados e encerramento (US1, US8;
 * REQ-EQP-001..012, REQ-EQP-070).
 * - Um único vínculo operacional ativo por colaborador no negócio (D52); transições de vínculo
 *   gravam histórico imutável (`workforce_engagement_history`).
 * - Gerente atua apenas nas filiais do escopo; Proprietário na rede toda.
 */
export interface ProfessionalDeps {
  readonly tenant: Kysely<WorkforceTenantDb>;
  readonly ports: WorkforcePorts;
  readonly now?: (() => Date) | undefined;
}

export interface ProfessionalServiceItemView {
  readonly item_kind: 'service' | 'combo';
  readonly item_id: string;
  readonly enabled: boolean;
  readonly duration_min: number | null;
  readonly price: JsonMoney | null;
  readonly valid_from: string;
  readonly override_version_id: string | null;
}

export interface ProfessionalView {
  readonly professional_id: string;
  readonly business_id: string;
  readonly person_id: string | null;
  readonly display_name: string;
  readonly photo_url: string | null;
  readonly bio: string | null;
  readonly specialties: string[];
  readonly engagement_kind: EngagementKind;
  readonly state: 'active' | 'ended';
  readonly recipient_state: RecipientState;
  readonly branch_ids: string[];
  readonly has_app_access: boolean;
  readonly start_date: string;
  readonly end_date: string | null;
  readonly council: string | null;
  readonly registration_number: string | null;
  readonly registration_uf: string | null;
  readonly services: ProfessionalServiceItemView[];
}

const dateStr = (d: string | Date | null): string | null => (d === null ? null : typeof d === 'string' ? d.slice(0, 10) : d.toISOString().slice(0, 10));
const jsonArray = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === 'string') {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
};

export async function loadProfessional(tenant: Kysely<WorkforceTenantDb>, c: Caller, professionalId: string): Promise<ProfessionalView> {
  if (!/^[0-9a-f-]{36}$/i.test(professionalId)) throw notFound();
  const proBin = uuidToBin(professionalId);
  const row = await tenant.selectFrom('workforce_professional').selectAll().where('professional_id', '=', proBin).executeTakeFirst();
  if (!row) throw notFound();

  const branches = await tenant.selectFrom('workforce_professional_branch').select('branch_id').where('professional_id', '=', proBin).execute();
  const branchIds = branches.map((b) => binToUuid(b.branch_id));
  if (c.branchScope !== null && !branchIds.some((bid) => reachesBranch(c, bid))) throw notFound();

  const eng = await tenant
    .selectFrom('workforce_engagement')
    .selectAll()
    .where('professional_id', '=', proBin)
    .orderBy('created_at', 'desc')
    .executeTakeFirst();

  const svcs = await tenant.selectFrom('workforce_professional_service').selectAll().where('professional_id', '=', proBin).execute();

  return {
    professional_id: professionalId,
    business_id: binToUuid(row.business_id),
    person_id: row.person_id ? binToUuid(row.person_id) : null,
    display_name: row.display_name,
    photo_url: row.photo_url,
    bio: row.bio,
    specialties: jsonArray(row.specialties),
    engagement_kind: eng?.kind ?? 'commissioned',
    state: row.state,
    recipient_state: row.recipient_state,
    branch_ids: branchIds,
    has_app_access: row.person_id !== null,
    start_date: dateStr(eng?.start_date ?? row.created_at) ?? new Date().toISOString().slice(0, 10),
    end_date: dateStr(eng?.end_date ?? null),
    council: row.council,
    registration_number: row.registration_number,
    registration_uf: row.registration_uf,
    services: svcs.map((s) => {
      const itemId = binToUuid(s.item_id);
      return {
        item_kind: s.item_kind,
        item_id: itemId,
        enabled: true,
        duration_min: s.duration_min,
        price: s.price_cents !== null ? moneyToJson(money(centsOf(s.price_cents), 'BRL')) : null,
        valid_from: new Date(s.valid_from).toISOString(),
        override_version_id: overrideVersionId({
          professionalId,
          itemKind: s.item_kind,
          itemId,
          durationMin: s.duration_min,
          priceCents: s.price_cents,
          validFrom: s.valid_from,
        }),
      };
    }),
  };
}

export async function listProfessionals(
  tenant: Kysely<WorkforceTenantDb>,
  c: Caller,
  opts: { readonly businessId?: string | undefined; readonly branchId?: string | undefined; readonly includeInactive?: boolean | undefined },
): Promise<ProfessionalView[]> {
  if (opts.branchId && !reachesBranch(c, opts.branchId)) throw notFound();
  let q = tenant.selectFrom('workforce_professional').selectAll().orderBy('created_at', 'desc');
  if (opts.businessId) q = q.where('business_id', '=', uuidToBin(opts.businessId));
  if (!opts.includeInactive) q = q.where('state', '=', 'active');
  const rows = await q.execute();
  if (rows.length === 0) return [];

  const proBins = rows.map((r) => r.professional_id);
  const brRows = await tenant.selectFrom('workforce_professional_branch').selectAll().where('professional_id', 'in', proBins).execute();
  const engRows = await tenant.selectFrom('workforce_engagement').selectAll().where('professional_id', 'in', proBins).execute();
  const svcRows = await tenant.selectFrom('workforce_professional_service').selectAll().where('professional_id', 'in', proBins).execute();

  const out: ProfessionalView[] = [];
  for (const r of rows) {
    const pid = binToUuid(r.professional_id);
    const branchIds = brRows.filter((b) => b.professional_id.equals(r.professional_id)).map((b) => binToUuid(b.branch_id));
    if (c.branchScope !== null && !branchIds.some((bid) => reachesBranch(c, bid))) continue;
    if (opts.branchId && !branchIds.includes(opts.branchId)) continue;
    const eng = engRows.find((e) => e.professional_id.equals(r.professional_id));
    const svcs = svcRows.filter((s) => s.professional_id.equals(r.professional_id));
    out.push({
      professional_id: pid,
      business_id: binToUuid(r.business_id),
      person_id: r.person_id ? binToUuid(r.person_id) : null,
      display_name: r.display_name,
      photo_url: r.photo_url,
      bio: r.bio,
      specialties: jsonArray(r.specialties),
      engagement_kind: eng?.kind ?? 'commissioned',
      state: r.state,
      recipient_state: r.recipient_state,
      branch_ids: branchIds,
      has_app_access: r.person_id !== null,
      start_date: dateStr(eng?.start_date ?? r.created_at) ?? new Date().toISOString().slice(0, 10),
      end_date: dateStr(eng?.end_date ?? null),
      council: r.council,
      registration_number: r.registration_number,
      registration_uf: r.registration_uf,
      services: svcs.map((s) => {
        const itemId = binToUuid(s.item_id);
        return {
          item_kind: s.item_kind,
          item_id: itemId,
          enabled: true,
          duration_min: s.duration_min,
          price: s.price_cents !== null ? moneyToJson(money(centsOf(s.price_cents), 'BRL')) : null,
          valid_from: new Date(s.valid_from).toISOString(),
          override_version_id: overrideVersionId({
            professionalId: pid,
            itemKind: s.item_kind,
            itemId,
            durationMin: s.duration_min,
            priceCents: s.price_cents,
            validFrom: s.valid_from,
          }),
        };
      }),
    });
  }
  return out;
}

export async function createProfessional(
  deps: ProfessionalDeps,
  c: Caller,
  input: {
    readonly business_id?: string | undefined;
    readonly display_name: string;
    readonly email?: string | undefined;
    readonly branch_ids?: readonly string[] | undefined;
    readonly engagement_kind: EngagementKind;
    readonly start_date: string;
    readonly specialties?: readonly string[] | undefined;
    readonly bio?: string | undefined;
    readonly council?: string | undefined;
    readonly registration_number?: string | undefined;
    readonly registration_uf?: string | undefined;
  },
): Promise<ProfessionalView> {
  if (!isOwner(c) && !isManager(c)) throw forbidden();
  if ((input.council || input.registration_number || input.registration_uf) && (!input.council || !input.registration_number || !input.registration_uf)) {
    throw new AppError('workforce.registration_incomplete', 422);
  }

  let businessId = input.business_id;
  let branchIds = input.branch_ids ? [...new Set(input.branch_ids)] : undefined;
  if (!businessId) {
    const biz = await deps.tenant.selectFrom('workforce_business_ref').select('business_id').executeTakeFirst();
    if (!biz) {
      const summary = await deps.ports.tenancy.getBusinessesSummary({ tenantId: c.tenantId });
      businessId = summary[0]?.business_id;
      if (!branchIds && summary[0]) branchIds = summary[0].branches.map((b) => b.branch_id);
    } else {
      businessId = binToUuid(biz.business_id);
    }
  }
  if (!businessId) throw new AppError('workforce.business_missing', 422);

  if (!branchIds || branchIds.length === 0) {
    if (isManager(c) && c.branchScope?.length) {
      branchIds = [...c.branchScope];
    } else {
      const brs = await deps.tenant.selectFrom('workforce_branch_ref').select('branch_id').where('business_id', '=', uuidToBin(businessId)).execute();
      branchIds = brs.map((b) => binToUuid(b.branch_id));
    }
  }
  if (branchIds.some((bid) => !reachesBranch(c, bid))) throw notFound();
  if (isManager(c) && branchIds.length === 0) throw forbidden();

  const recipientState = await deps.ports.psp.recipientStateFor({ tenantId: c.tenantId, professionalId: 'new', engagementKind: input.engagement_kind });
  const proId = newId();
  const engId = newId();
  const proBin = uuidToBin(proId);
  const bizBin = uuidToBin(businessId);
  const engBin = uuidToBin(engId);

  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .insertInto('workforce_professional')
      .values({
        professional_id: proBin,
        business_id: bizBin,
        person_id: null,
        display_name: input.display_name.trim(),
        bio: input.bio?.trim() ?? null,
        specialties: JSON.stringify(input.specialties ?? []),
        photo_media_id: null,
        photo_url: null,
        image_consent_at: null,
        council: input.council?.trim() ?? null,
        registration_number: input.registration_number?.trim() ?? null,
        registration_uf: input.registration_uf?.toUpperCase() ?? null,
        state: 'active',
        recipient_state: recipientState,
      })
      .execute();
    await trx
      .insertInto('workforce_engagement')
      .values({
        engagement_id: engBin,
        professional_id: proBin,
        business_id: bizBin,
        kind: input.engagement_kind,
        start_date: input.start_date,
        end_date: null,
        state: 'active',
      })
      .execute();
    await trx
      .insertInto('workforce_engagement_history')
      .values({
        history_id: uuidToBin(newId()),
        engagement_id: engBin,
        professional_id: proBin,
        kind: input.engagement_kind,
        effective_from: input.start_date,
        effective_to: null,
        changed_by: uuidToBin(c.accountId),
      })
      .execute();
    for (const bid of branchIds) {
      await trx.insertInto('workforce_professional_branch').values({ professional_id: proBin, branch_id: uuidToBin(bid) }).execute();
    }
    await publishEvent(trx, 'workforce.professional.created.v1', { professional_id: proId, person_id: null, business_id: businessId, branch_ids: branchIds }, c);
    await auditAction(trx, c, {
      action: 'workforce.professional.create',
      target: { type: 'professional', id: proId },
      details: { engagement_kind: input.engagement_kind, branch_ids: branchIds },
    });
  });

  if (input.email) {
    const invited = await deps.ports.identity.inviteStaff({
      tenantId: c.tenantId,
      email: input.email,
      role: 'professional',
      branchIds,
      invitedBy: c.accountId,
    });
    await deps.tenant.updateTable('workforce_professional').set({ invitation_id: uuidToBin(invited.invitation_id) }).where('professional_id', '=', proBin).execute();
  }

  return loadProfessional(deps.tenant, c, proId);
}

export async function updateProfessional(
  deps: ProfessionalDeps,
  c: Caller,
  professionalId: string,
  patch: {
    readonly display_name?: string | undefined;
    readonly branch_ids?: readonly string[] | undefined;
    readonly engagement_kind?: EngagementKind | undefined;
    readonly engagement_effective_from?: string | undefined;
    readonly specialties?: readonly string[] | undefined;
    readonly bio?: string | null | undefined;
    readonly council?: string | null | undefined;
    readonly registration_number?: string | null | undefined;
    readonly registration_uf?: string | null | undefined;
    readonly photo_url?: string | null | undefined;
  },
): Promise<ProfessionalView> {
  if (!isOwner(c) && !isManager(c)) throw forbidden();
  const current = await loadProfessional(deps.tenant, c, professionalId);
  if (current.state === 'ended') throw new AppError('workforce.engagement_ended', 409);

  if (patch.branch_ids) {
    if (patch.branch_ids.some((bid) => !reachesBranch(c, bid))) throw notFound();
    if (!isOwner(c) && patch.branch_ids.length === 0) throw forbidden();
  }

  const proBin = uuidToBin(professionalId);
  const now = deps.now?.() ?? new Date();
  await deps.tenant.transaction().execute(async (trx) => {
    const proPatch: Record<string, unknown> = { updated_at: now };
    if (patch.display_name !== undefined) proPatch.display_name = patch.display_name.trim();
    if (patch.specialties !== undefined) proPatch.specialties = JSON.stringify(patch.specialties);
    if (patch.bio !== undefined) proPatch.bio = patch.bio;
    if (patch.council !== undefined) proPatch.council = patch.council;
    if (patch.registration_number !== undefined) proPatch.registration_number = patch.registration_number;
    if (patch.registration_uf !== undefined) proPatch.registration_uf = patch.registration_uf?.toUpperCase() ?? null;
    if (patch.photo_url !== undefined) proPatch.photo_url = patch.photo_url;

    if (patch.engagement_kind !== undefined && patch.engagement_kind !== current.engagement_kind) {
      const effectiveFrom = patch.engagement_effective_from ?? now.toISOString().slice(0, 10);
      const eng = await trx.selectFrom('workforce_engagement').selectAll().where('professional_id', '=', proBin).where('state', '=', 'active').executeTakeFirst();
      if (eng) {
        await trx.updateTable('workforce_engagement').set({ kind: patch.engagement_kind, updated_at: now }).where('engagement_id', '=', eng.engagement_id).execute();
        await trx
          .insertInto('workforce_engagement_history')
          .values({
            history_id: uuidToBin(newId()),
            engagement_id: eng.engagement_id,
            professional_id: proBin,
            kind: patch.engagement_kind,
            effective_from: effectiveFrom,
            effective_to: null,
            changed_by: uuidToBin(c.accountId),
          })
          .execute();
      }
      proPatch.recipient_state = await deps.ports.psp.recipientStateFor({ tenantId: c.tenantId, professionalId, engagementKind: patch.engagement_kind });
    }

    await trx.updateTable('workforce_professional').set(proPatch).where('professional_id', '=', proBin).execute();

    if (patch.branch_ids) {
      await trx.deleteFrom('workforce_professional_branch').where('professional_id', '=', proBin).execute();
      for (const bid of [...new Set(patch.branch_ids)]) {
        await trx.insertInto('workforce_professional_branch').values({ professional_id: proBin, branch_id: uuidToBin(bid) }).execute();
      }
    }
    await auditAction(trx, c, {
      action: 'workforce.professional.update',
      target: { type: 'professional', id: professionalId },
      details: { ...(patch.engagement_kind ? { engagement_kind: patch.engagement_kind } : {}) },
    });
  });

  return loadProfessional(deps.tenant, c, professionalId);
}

export async function setProfessionalServices(
  deps: ProfessionalDeps,
  c: Caller,
  professionalId: string,
  items: readonly {
    readonly item_kind: 'service' | 'combo';
    readonly item_id: string;
    readonly duration_min?: number | null | undefined;
    readonly price?: Money | null | undefined;
    readonly valid_from?: string | undefined;
  }[],
): Promise<{ items: ProfessionalServiceItemView[] }> {
  if (!isOwner(c) && !isManager(c)) throw forbidden();
  await loadProfessional(deps.tenant, c, professionalId);

  const enabledServices = new Set(items.filter((i) => i.item_kind === 'service').map((i) => i.item_id));
  for (const item of items) {
    if (item.item_kind === 'combo') {
      const steps = await deps.ports.catalog.getComboStepServiceIds({ tenantId: c.tenantId, comboId: item.item_id });
      if (steps && steps.some((sid) => !enabledServices.has(sid))) {
        throw new AppError('workforce.combo_missing_steps', 422);
      }
    }
  }

  const proBin = uuidToBin(professionalId);
  const now = deps.now?.() ?? new Date();
  await deps.tenant.transaction().execute(async (trx) => {
    await trx.deleteFrom('workforce_professional_service').where('professional_id', '=', proBin).execute();
    for (const i of items) {
      const priceCents = i.price ? i.price.cents : null;
      await trx
        .insertInto('workforce_professional_service')
        .values({
          professional_id: proBin,
          item_kind: i.item_kind,
          item_id: uuidToBin(i.item_id),
          duration_min: i.duration_min ?? null,
          price_cents: priceCents,
          currency: priceCents !== null ? 'BRL' : null,
          valid_from: i.valid_from ? new Date(i.valid_from) : now,
          updated_at: now,
        })
        .execute();
    }
  });

  const updated = await loadProfessional(deps.tenant, c, professionalId);
  return { items: updated.services };
}

/**
 * Encerra o vínculo (US8; REQ-EQP-062). Data futura agenda o fim: o colaborador atende até ela e a
 * tarefa `end-due-engagements` encerra depois. Hoje, no passado ou com `end_immediately`, encerra na hora.
 */
export async function endEngagement(
  deps: ProfessionalDeps,
  c: Caller,
  professionalId: string,
  input: { readonly end_date: string; readonly end_immediately?: boolean | undefined },
): Promise<ProfessionalView> {
  if (!isOwner(c)) throw forbidden();
  const pro = await loadProfessional(deps.tenant, c, professionalId);
  if (pro.state === 'ended') return pro;

  const now = deps.now?.() ?? new Date();
  const timezone = await engagementTimezone(deps.tenant, pro.branch_ids);
  const scheduled = !input.end_immediately && input.end_date > localDateOf(now, timezone);
  const cutoff = scheduled ? localDateTimeToUtc(addDaysIso(input.end_date, 1), '00:00', timezone) : new Date(`${input.end_date}T23:59:59.999Z`);
  const futureCount = await deps.ports.appointments.countFutureForProfessional({
    tenantId: c.tenantId,
    professionalId,
    fromUtc: input.end_immediately ? now : cutoff,
  });
  if (futureCount !== null && futureCount > 0) {
    throw new AppError('workforce.unresolved_future_appointments', 409);
  }

  if (scheduled) {
    await scheduleEnding(deps.tenant, c, pro, { endDate: input.end_date, cutoff, now });
    return { ...pro, end_date: input.end_date };
  }

  await deps.tenant.transaction().execute(async (trx) => {
    await finishEngagement(trx, c, pro, { endDate: input.end_date, changedBy: c.accountId, now });
    await auditAction(trx, c, {
      action: 'workforce.engagement.end',
      target: { type: 'professional', id: professionalId },
      details: { end_date: input.end_date },
    });
  });

  if (pro.person_id) {
    await deps.ports.identity.revokeProfessionalRole({
      tenantId: c.tenantId,
      personId: pro.person_id,
      actorAccountId: c.accountId,
    });
  }

  return { ...pro, state: 'ended', end_date: input.end_date };
}

type EndingPro = Pick<ProfessionalView, 'professional_id' | 'person_id' | 'business_id' | 'branch_ids'>;
type TenantTrx = Transaction<WorkforceTenantDb>;
type EventActor = Parameters<typeof publishEvent>[3];

async function engagementTimezone(db: Kysely<WorkforceTenantDb>, branchIds: readonly string[]): Promise<string> {
  if (branchIds.length === 0) return 'America/Sao_Paulo';
  const row = await db.selectFrom('workforce_branch_hours_view').select('timezone').where('branch_id', 'in', branchIds.map(uuidToBin)).executeTakeFirst();
  return row?.timezone ?? 'America/Sao_Paulo';
}

const endedData = (pro: EndingPro, endDate: string) => ({
  professional_id: pro.professional_id,
  person_id: pro.person_id,
  business_id: pro.business_id,
  branch_ids: pro.branch_ids,
  end_date: endDate,
});

async function scheduleEnding(
  tenant: Kysely<WorkforceTenantDb>,
  c: Caller,
  pro: ProfessionalView,
  input: { readonly endDate: string; readonly cutoff: Date; readonly now: Date },
): Promise<void> {
  await tenant.transaction().execute(async (trx) => {
    await trx
      .updateTable('workforce_engagement')
      .set({ end_date: input.endDate, end_requested_by: uuidToBin(c.accountId), updated_at: input.now })
      .where('professional_id', '=', uuidToBin(pro.professional_id))
      .where('state', '=', 'active')
      .execute();
    await publishEvent(trx, 'workforce.engagement.ending_scheduled.v1', endedData(pro, input.endDate), c);
    await publishEvent(
      trx,
      'workforce.availability.changed.v1',
      {
        professional_id: pro.professional_id,
        branch_id: null,
        // Uma data remarcada para mais tarde também devolve os dias antes dela.
        from: input.now.toISOString(),
        to: new Date(input.cutoff.getTime() + 365 * 86_400_000).toISOString(),
        cause: 'engagement_end',
        // Já conferido: não há agendamento depois da data de fim.
        affects_appointments: false,
      },
      c,
    );
    await auditAction(trx, c, {
      action: 'workforce.engagement.end',
      target: { type: 'professional', id: pro.professional_id },
      details: { end_date: input.endDate, scheduled: true },
    });
  });
}

/** O fim em si: estado, histórico e eventos, na mesma transação. */
async function finishEngagement(
  trx: TenantTrx,
  actor: EventActor,
  pro: EndingPro,
  input: { readonly endDate: string; readonly changedBy: string; readonly now: Date },
): Promise<void> {
  const proBin = uuidToBin(pro.professional_id);
  const { now } = input;
  await trx.updateTable('workforce_professional').set({ state: 'ended', updated_at: now }).where('professional_id', '=', proBin).execute();
  const eng = await trx.selectFrom('workforce_engagement').selectAll().where('professional_id', '=', proBin).where('state', '=', 'active').executeTakeFirst();
  if (eng) {
    await trx.updateTable('workforce_engagement').set({ state: 'ended', end_date: input.endDate, updated_at: now }).where('engagement_id', '=', eng.engagement_id).execute();
    await trx
      .insertInto('workforce_engagement_history')
      .values({
        history_id: uuidToBin(newId()),
        engagement_id: eng.engagement_id,
        professional_id: proBin,
        kind: eng.kind,
        effective_from: input.endDate,
        effective_to: input.endDate,
        changed_by: uuidToBin(input.changedBy),
      })
      .execute();
  }
  await publishEvent(trx, 'workforce.engagement.ended.v1', endedData(pro, input.endDate), actor);
  await publishEvent(
    trx,
    'workforce.availability.changed.v1',
    {
      professional_id: pro.professional_id,
      branch_id: null,
      from: now.toISOString(),
      to: new Date(now.getTime() + 365 * 86_400_000).toISOString(),
      cause: 'engagement_end',
    },
    actor,
  );

  // Verifica se alguma filial ficou sem colaboradores ativos (SC-008 / asyncapi)
  for (const bid of pro.branch_ids) {
    const remaining = await trx
      .selectFrom('workforce_professional_branch as pb')
      .innerJoin('workforce_professional as p', 'p.professional_id', 'pb.professional_id')
      .select('p.professional_id')
      .where('pb.branch_id', '=', uuidToBin(bid))
      .where('p.state', '=', 'active')
      .execute();
    if (remaining.length === 0) {
      await publishEvent(trx, 'workforce.branch.no_active_professionals.v1', { branch_id: bid, since: input.endDate }, actor);
    }
  }
}

/**
 * Tarefa `end-due-engagements`: encerra os vínculos cuja data de fim passou, no fuso da filial. O papel sai
 * primeiro: se a identidade falhar, o vínculo continua como está e a próxima volta tenta de novo.
 */
export async function endDueEngagements(
  deps: { readonly tenant: Kysely<WorkforceTenantDb>; readonly identity: () => ProfessionalDeps['ports']['identity'] },
  tenantId: string,
  now = new Date(),
): Promise<number> {
  const due = await deps.tenant
    .selectFrom('workforce_engagement as e')
    .innerJoin('workforce_professional as p', 'p.professional_id', 'e.professional_id')
    .select(['e.engagement_id', 'e.end_date', 'e.end_requested_by', 'p.professional_id', 'p.person_id', 'p.business_id'])
    .where('e.state', '=', 'active')
    .where('e.end_requested_by', 'is not', null)
    .where('e.end_date', '<=', now.toISOString().slice(0, 10) as never)
    .execute();

  let ended = 0;
  for (const row of due) {
    const branches = await deps.tenant.selectFrom('workforce_professional_branch').select('branch_id').where('professional_id', '=', row.professional_id).execute();
    const branchIds = branches.map((b) => binToUuid(b.branch_id));
    const endDate = dateStr(row.end_date);
    if (!endDate || endDate >= localDateOf(now, await engagementTimezone(deps.tenant, branchIds))) continue;
    const pro: EndingPro = {
      professional_id: binToUuid(row.professional_id),
      person_id: row.person_id ? binToUuid(row.person_id) : null,
      business_id: binToUuid(row.business_id),
      branch_ids: branchIds,
    };
    const requestedBy = row.end_requested_by ? binToUuid(row.end_requested_by) : actorUuid(DOMAIN);
    if (pro.person_id) await deps.identity().revokeProfessionalRole({ tenantId, personId: pro.person_id, actorAccountId: requestedBy });

    const done = await deps.tenant.transaction().execute(async (trx) => {
      const still = await trx.selectFrom('workforce_engagement').select(['state', 'end_date']).where('engagement_id', '=', row.engagement_id).forUpdate().executeTakeFirst();
      if (still?.state !== 'active' || dateStr(still.end_date) !== endDate) return false;
      const correlationId = newId();
      await finishEngagement(trx, { tenantId, correlationId }, pro, { endDate, changedBy: requestedBy, now });
      await recordWorkforceAudit(trx, {
        category: 'tenant_admin',
        action: 'workforce.engagement.end',
        profile: 'system',
        actorId: DOMAIN,
        tenantId,
        target: { type: 'professional', id: pro.professional_id },
        requestId: correlationId,
        correlationId,
        details: { end_date: endDate, scheduled: true },
      });
      return true;
    });
    if (done) ended += 1;
  }
  return ended;
}

export interface EligibleProfessionalView {
  readonly professional_id: string;
  readonly person_id: string | null;
  readonly display_name: string;
  readonly duration_min: number | null;
  readonly price: JsonMoney | null;
  readonly valid_from: string;
  readonly override_version_id: string | null;
}

/** Lista profissionais ativos habilitados para o serviço/combo na filial (endpoint interno 008/009). */
export async function listEligibleProfessionals(
  tenant: Kysely<WorkforceTenantDb>,
  branchId: string,
  itemKind: 'service' | 'combo',
  itemId: string,
): Promise<EligibleProfessionalView[]> {
  if (!/^[0-9a-f-]{36}$/i.test(branchId) || !/^[0-9a-f-]{36}$/i.test(itemId)) return [];
  const rows = await tenant
    .selectFrom('workforce_professional as p')
    .innerJoin('workforce_professional_branch as pb', 'pb.professional_id', 'p.professional_id')
    .innerJoin('workforce_professional_service as ps', 'ps.professional_id', 'p.professional_id')
    .select(['p.professional_id', 'p.person_id', 'p.display_name', 'ps.duration_min', 'ps.price_cents', 'ps.valid_from'])
    .where('p.state', '=', 'active')
    .where('pb.branch_id', '=', uuidToBin(branchId))
    .where('ps.item_kind', '=', itemKind)
    .where('ps.item_id', '=', uuidToBin(itemId))
    .orderBy('p.professional_id')
    .execute();

  return rows.map((r) => {
    const proId = binToUuid(r.professional_id);
    return {
      professional_id: proId,
      person_id: r.person_id ? binToUuid(r.person_id) : null,
      display_name: r.display_name,
      duration_min: r.duration_min,
      price: r.price_cents !== null ? moneyToJson(money(centsOf(r.price_cents), 'BRL')) : null,
      valid_from: new Date(r.valid_from).toISOString(),
      override_version_id: overrideVersionId({
        professionalId: proId,
        itemKind,
        itemId,
        durationMin: r.duration_min,
        priceCents: r.price_cents,
        validFrom: r.valid_from,
      }),
    };
  });
}
