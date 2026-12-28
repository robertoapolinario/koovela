import type { Kysely, Selectable } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { uploadImage, type ObjectStore } from '@koovela/platform-media';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { forbidden, notFound, reachesBranch, type Caller } from '../context.ts';
import type { PortfolioPhotoState, WorkforceTenantDb } from '../db.ts';
import type { WorkforcePorts } from '../ports.ts';

export const MAX_PORTFOLIO_PHOTOS = 30;
export const DEFAULT_CONSENT_TEXT_VERSION = 'v1';

export interface PortfolioDeps {
  readonly tenant: Kysely<WorkforceTenantDb>;
  readonly ports: WorkforcePorts;
  readonly store: ObjectStore;
  readonly cdnBaseUrl: string;
  readonly maxBytes: number;
  readonly now?: (() => Date) | undefined;
}

export interface PortfolioPhotoView {
  readonly photo_id: string;
  readonly professional_id: string;
  readonly media_id: string;
  readonly url: string;
  readonly caption: string | null;
  readonly consent_text_version: string;
  readonly consented_at: string;
  readonly state: PortfolioPhotoState;
  readonly decided_by: string | null;
  readonly decided_at: string | null;
  readonly created_at: string;
}

const toView = (row: Selectable<WorkforceTenantDb['workforce_portfolio_photo']>): PortfolioPhotoView => ({
  photo_id: binToUuid(row.photo_id),
  professional_id: binToUuid(row.professional_id),
  media_id: binToUuid(row.media_id),
  url: row.url,
  caption: row.caption,
  consent_text_version: row.consent_text_version,
  consented_at: new Date(row.consented_at).toISOString(),
  state: row.state,
  decided_by: row.decided_by ? binToUuid(row.decided_by) : null,
  decided_at: row.decided_at ? new Date(row.decided_at).toISOString() : null,
  created_at: new Date(row.created_at).toISOString(),
});

async function ownProfessional(tenant: Kysely<WorkforceTenantDb>, ports: WorkforcePorts, c: Caller) {
  const pid = c.personId ?? (await ports.identity.resolvePersonId?.({ accountId: c.accountId, tenantId: c.tenantId }));
  const candidate = pid ?? c.accountId;
  const row = await tenant
    .selectFrom('workforce_professional')
    .select(['professional_id', 'business_id'])
    .where('person_id', '=', uuidToBin(candidate))
    .where('state', '=', 'active')
    .executeTakeFirst();
  if (!row) throw notFound();
  return row;
}

async function isApprovalRequired(tenant: Kysely<WorkforceTenantDb>, businessId: Buffer): Promise<boolean> {
  const row = await tenant
    .selectFrom('workforce_portfolio_settings')
    .select('require_approval')
    .where('business_id', '=', businessId)
    .executeTakeFirst();
  // Ligada por padrão (spec 007 Assumptions / REQ-EQP-060).
  return row ? Boolean(Number(row.require_approval)) : true;
}

const isOwnerOrManager = (c: Caller): boolean => c.roles.includes('owner') || c.roles.includes('manager');

export async function listMyPortfolio(
  tenant: Kysely<WorkforceTenantDb>,
  ports: WorkforcePorts,
  c: Caller,
): Promise<{ items: PortfolioPhotoView[]; count: number; limit: number }> {
  const pro = await ownProfessional(tenant, ports, c);
  const rows = await tenant
    .selectFrom('workforce_portfolio_photo')
    .selectAll()
    .where('professional_id', '=', pro.professional_id)
    .orderBy('created_at', 'desc')
    .execute();
  const activeCount = rows.filter((r) => r.state !== 'rejected').length;
  return { items: rows.map(toView), count: activeCount, limit: MAX_PORTFOLIO_PHOTOS };
}

export async function uploadPortfolioPhoto(
  deps: PortfolioDeps,
  c: Caller,
  input: {
    readonly body: Buffer;
    readonly consent: boolean;
    readonly consentTextVersion: string;
    readonly caption?: string | null | undefined;
  },
): Promise<PortfolioPhotoView> {
  const consentVersion = input.consentTextVersion.trim();
  if (input.consent !== true || !consentVersion) {
    throw new AppError('workforce.image_consent_required', 422);
  }
  const pro = await ownProfessional(deps.tenant, deps.ports, c);

  const countRow = await deps.tenant
    .selectFrom('workforce_portfolio_photo')
    .select(({ fn }) => fn.countAll<number | string>().as('total'))
    .where('professional_id', '=', pro.professional_id)
    .where('state', 'in', ['pending', 'approved'])
    .executeTakeFirst();
  if (Number(countRow?.total ?? 0) >= MAX_PORTFOLIO_PHOTOS) {
    throw new AppError('workforce.portfolio_limit_reached', 422);
  }

  const mediaId = newId();
  // `uploadImage` remove EXIF e geolocalização antes de gravar no ObjectStore (REQ-EQP-061).
  const up = await uploadImage(
    { store: deps.store, cdnBaseUrl: deps.cdnBaseUrl, maxBytes: deps.maxBytes },
    { tenantId: c.tenantId, mediaId, body: input.body },
  );
  const url =
    up.urls.webp[640] ??
    up.urls.webp[320] ??
    Object.values(up.urls.webp)[0] ??
    Object.values(up.urls.avif)[0];
  if (!url) throw new AppError('workforce.media_upload_failed', 502);

  const requireApproval = await isApprovalRequired(deps.tenant, pro.business_id);
  const photoId = newId();
  const now = deps.now?.() ?? new Date();
  const state: PortfolioPhotoState = requireApproval ? 'pending' : 'approved';

  await deps.tenant
    .insertInto('workforce_portfolio_photo')
    .values({
      photo_id: uuidToBin(photoId),
      professional_id: pro.professional_id,
      media_id: uuidToBin(mediaId),
      url,
      caption: input.caption?.trim().slice(0, 140) || null,
      consent_text_version: consentVersion.slice(0, 32),
      consented_at: now,
      state,
      decided_by: requireApproval ? null : uuidToBin(c.accountId),
      decided_at: requireApproval ? null : now,
      created_at: now,
    })
    .execute();

  const saved = await deps.tenant
    .selectFrom('workforce_portfolio_photo')
    .selectAll()
    .where('photo_id', '=', uuidToBin(photoId))
    .executeTakeFirstOrThrow();
  return toView(saved);
}

export async function deleteMyPortfolioPhoto(
  tenant: Kysely<WorkforceTenantDb>,
  ports: WorkforcePorts,
  c: Caller,
  photoId: string,
): Promise<void> {
  const pro = await ownProfessional(tenant, ports, c);
  const r = await tenant
    .deleteFrom('workforce_portfolio_photo')
    .where('photo_id', '=', uuidToBin(photoId))
    .where('professional_id', '=', pro.professional_id)
    .executeTakeFirst();
  if (Number(r.numDeletedRows ?? 0n) === 0) throw notFound();
}

export async function listPortfolioQueue(
  tenant: Kysely<WorkforceTenantDb>,
  c: Caller,
  state: PortfolioPhotoState = 'pending',
): Promise<{ items: PortfolioPhotoView[] }> {
  if (!isOwnerOrManager(c)) throw forbidden();
  const rows = await tenant
    .selectFrom('workforce_portfolio_photo')
    .selectAll()
    .where('state', '=', state)
    .orderBy('created_at', 'asc')
    .execute();
  if (c.roles.includes('owner') || rows.length === 0) {
    return { items: rows.map(toView) };
  }
  const proBins = [...new Set(rows.map((r) => r.professional_id.toString('hex')))].map((h) => Buffer.from(h, 'hex'));
  const branchRows = await tenant
    .selectFrom('workforce_professional_branch')
    .select(['professional_id', 'branch_id'])
    .where('professional_id', 'in', proBins)
    .execute();
  const allowedPros = new Set(
    branchRows
      .filter((b) => reachesBranch(c, binToUuid(b.branch_id)))
      .map((b) => b.professional_id.toString('hex')),
  );
  return { items: rows.filter((r) => allowedPros.has(r.professional_id.toString('hex'))).map(toView) };
}

export async function decidePortfolioPhoto(
  tenant: Kysely<WorkforceTenantDb>,
  c: Caller,
  photoId: string,
  decision: 'approve' | 'reject',
  now: Date = new Date(),
): Promise<PortfolioPhotoView> {
  if (!isOwnerOrManager(c)) throw forbidden();
  const row = await tenant
    .selectFrom('workforce_portfolio_photo')
    .selectAll()
    .where('photo_id', '=', uuidToBin(photoId))
    .executeTakeFirst();
  if (!row) throw notFound();

  if (!c.roles.includes('owner')) {
    const branches = await tenant
      .selectFrom('workforce_professional_branch')
      .select('branch_id')
      .where('professional_id', '=', row.professional_id)
      .execute();
    if (!branches.some((b) => reachesBranch(c, binToUuid(b.branch_id)))) {
      throw forbidden();
    }
  }

  const nextState: PortfolioPhotoState = decision === 'approve' ? 'approved' : 'rejected';
  await tenant
    .updateTable('workforce_portfolio_photo')
    .set({
      state: nextState,
      decided_by: uuidToBin(c.accountId),
      decided_at: now,
    })
    .where('photo_id', '=', uuidToBin(photoId))
    .execute();

  const updated = await tenant
    .selectFrom('workforce_portfolio_photo')
    .selectAll()
    .where('photo_id', '=', uuidToBin(photoId))
    .executeTakeFirstOrThrow();
  return toView(updated);
}

export async function updatePortfolioSettings(
  tenant: Kysely<WorkforceTenantDb>,
  c: Caller,
  businessId: string,
  requireApproval: boolean,
  now: Date = new Date(),
): Promise<{ business_id: string; require_approval: boolean }> {
  if (!c.roles.includes('owner')) throw forbidden();
  const bizBin = uuidToBin(businessId);
  const existing = await tenant
    .selectFrom('workforce_portfolio_settings')
    .select('business_id')
    .where('business_id', '=', bizBin)
    .executeTakeFirst();
  if (existing) {
    await tenant
      .updateTable('workforce_portfolio_settings')
      .set({ require_approval: requireApproval, updated_by: uuidToBin(c.accountId), updated_at: now })
      .where('business_id', '=', bizBin)
      .execute();
  } else {
    await tenant
      .insertInto('workforce_portfolio_settings')
      .values({ business_id: bizBin, require_approval: requireApproval, updated_by: uuidToBin(c.accountId), updated_at: now })
      .execute();
  }
  return { business_id: businessId, require_approval: requireApproval };
}
