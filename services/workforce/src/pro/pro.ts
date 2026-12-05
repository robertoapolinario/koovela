import type { Kysely, Selectable } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { uploadImage, type ObjectStore } from '@koovela/platform-media';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { notFound, type Caller } from '../context.ts';
import type { WorkforceTenantDb } from '../db.ts';
import type { WorkforcePorts } from '../ports.ts';

/**
 * Autoatendimento do profissional (US7; K05/KD5, D44/C7):
 * edita apenas o próprio perfil (nome, bio, especialidades e foto própria sem EXIF + consentimento).
 * Vitrine pública (public/public.ts) expõe somente perfil ativo sem vínculo, comissão ou PII.
 */
export interface ProDeps {
  readonly tenant: Kysely<WorkforceTenantDb>;
  readonly ports: WorkforcePorts;
  readonly store: ObjectStore;
  readonly cdnBaseUrl: string;
  readonly maxBytes: number;
  readonly now?: (() => Date) | undefined;
}

export interface SelfProProfileView {
  readonly professional_id: string;
  readonly display_name: string;
  readonly photo_url: string | null;
  readonly bio: string | null;
  readonly specialties: string[];
  readonly branch_ids: string[];
  readonly image_consent_at: string | null;
}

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

async function ownProfessional(tenant: Kysely<WorkforceTenantDb>, ports: WorkforcePorts, c: Caller) {
  const pid = c.personId ?? (await ports.identity.resolvePersonId?.({ accountId: c.accountId, tenantId: c.tenantId }));
  const candidate = pid ?? c.accountId;
  const row = await tenant
    .selectFrom('workforce_professional')
    .selectAll()
    .where('person_id', '=', uuidToBin(candidate))
    .where('state', '=', 'active')
    .executeTakeFirst();
  if (!row) throw notFound();
  const branches = await tenant.selectFrom('workforce_professional_branch').select('branch_id').where('professional_id', '=', row.professional_id).execute();
  return { row, branchIds: branches.map((b) => binToUuid(b.branch_id)) };
}

const viewOf = (row: Selectable<WorkforceTenantDb['workforce_professional']>, branchIds: string[]): SelfProProfileView => ({
  professional_id: binToUuid(row.professional_id),
  display_name: row.display_name,
  photo_url: row.photo_url,
  bio: row.bio,
  specialties: jsonArray(row.specialties),
  branch_ids: branchIds,
  image_consent_at: row.image_consent_at ? new Date(row.image_consent_at).toISOString() : null,
});

export async function getMyProProfile(tenant: Kysely<WorkforceTenantDb>, ports: WorkforcePorts, c: Caller): Promise<SelfProProfileView> {
  const { row, branchIds } = await ownProfessional(tenant, ports, c);
  return viewOf(row, branchIds);
}

export async function updateMyProProfile(
  tenant: Kysely<WorkforceTenantDb>,
  ports: WorkforcePorts,
  c: Caller,
  patch: { readonly display_name?: string | undefined; readonly bio?: string | null | undefined; readonly specialties?: readonly string[] | undefined },
): Promise<SelfProProfileView> {
  const { row } = await ownProfessional(tenant, ports, c);
  const now = new Date();
  await tenant
    .updateTable('workforce_professional')
    .set({
      ...(patch.display_name !== undefined ? { display_name: patch.display_name.trim() } : {}),
      ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
      ...(patch.specialties !== undefined ? { specialties: JSON.stringify(patch.specialties) } : {}),
      updated_at: now,
    })
    .where('professional_id', '=', row.professional_id)
    .execute();
  return getMyProProfile(tenant, ports, c);
}

export async function uploadMyProPhoto(deps: ProDeps, c: Caller, body: Buffer, consent: boolean): Promise<SelfProProfileView> {
  if (consent !== true) throw new AppError('workforce.image_consent_required', 422);
  const { row } = await ownProfessional(deps.tenant, deps.ports, c);
  const mediaId = newId();
  const up = await uploadImage({ store: deps.store, cdnBaseUrl: deps.cdnBaseUrl, maxBytes: deps.maxBytes }, { tenantId: c.tenantId, mediaId, body });
  const photoUrl = up.urls.webp[640] ?? up.urls.webp[320] ?? Object.values(up.urls.webp)[0] ?? Object.values(up.urls.avif)[0] ?? null;
  const now = deps.now?.() ?? new Date();
  await deps.tenant
    .updateTable('workforce_professional')
    .set({
      photo_media_id: uuidToBin(mediaId),
      photo_url: photoUrl,
      image_consent_at: now,
      updated_at: now,
    })
    .where('professional_id', '=', row.professional_id)
    .execute();
  return getMyProProfile(deps.tenant, deps.ports, c);
}
