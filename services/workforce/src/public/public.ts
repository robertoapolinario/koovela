import type { Kysely } from 'kysely';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { WorkforceTenantDb } from '../db.ts';

/**
 * Vitrine pública de colaboradores (`/v1/public/:slug/professionals`):
 * exibe apenas nome, foto, bio, especialidades, filiais e registro profissional (somente em
 * negócios de saúde). Nunca expõe vínculo, comissão, motivo de folga ou PII.
 */
export interface PublicPortfolioPhotoView {
  readonly photo_id: string;
  readonly url: string;
  readonly caption: string | null;
}

export interface PublicProfessionalView {
  readonly professional_id: string;
  readonly display_name: string;
  readonly photo_url: string | null;
  readonly bio: string | null;
  readonly specialties: string[];
  readonly branch_ids: string[];
  readonly council: string | null;
  readonly registration_number: string | null;
  readonly registration_uf: string | null;
  /** Somente fotos aprovadas (REQ-EQP-060 / REQ-EQP-070). */
  readonly portfolio: PublicPortfolioPhotoView[];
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

export async function listPublicProfessionals(
  tenant: Kysely<WorkforceTenantDb>,
  slug: string,
  opts: { readonly branchId?: string | undefined; readonly serviceId?: string | undefined } = {},
): Promise<{ items: PublicProfessionalView[] }> {
  const biz = await tenant
    .selectFrom('workforce_business_ref')
    .select(['business_id', 'health_restrictions', 'state'])
    .where('slug', '=', slug)
    .executeTakeFirst();
  if (!biz || biz.state !== 'published') return { items: [] };

  const pros = await tenant
    .selectFrom('workforce_professional')
    .selectAll()
    .where('business_id', '=', biz.business_id)
    .where('state', '=', 'active')
    .orderBy('display_name')
    .execute();
  if (pros.length === 0) return { items: [] };

  const proBins = pros.map((p) => p.professional_id);
  const [branches, portfolioRows] = await Promise.all([
    tenant.selectFrom('workforce_professional_branch').selectAll().where('professional_id', 'in', proBins).execute(),
    tenant
      .selectFrom('workforce_portfolio_photo')
      .select(['photo_id', 'professional_id', 'url', 'caption'])
      .where('professional_id', 'in', proBins)
      .where('state', '=', 'approved')
      .orderBy('created_at', 'desc')
      .execute()
      .catch(() => [] as { photo_id: Buffer; professional_id: Buffer; url: string; caption: string | null }[]),
  ]);

  let eligibleByService: Set<string> | null = null;
  if (opts.serviceId) {
    const svcs = await tenant
      .selectFrom('workforce_professional_service')
      .select('professional_id')
      .where('professional_id', 'in', proBins)
      .where('item_id', '=', uuidToBin(opts.serviceId))
      .execute();
    eligibleByService = new Set(svcs.map((s) => binToUuid(s.professional_id)));
  }

  const showHealthReg = Boolean(Number(biz.health_restrictions));
  const items: PublicProfessionalView[] = [];
  for (const p of pros) {
    const pid = binToUuid(p.professional_id);
    if (eligibleByService && !eligibleByService.has(pid)) continue;
    const brIds = branches.filter((b) => b.professional_id.equals(p.professional_id)).map((b) => binToUuid(b.branch_id));
    if (opts.branchId && !brIds.includes(opts.branchId)) continue;
    items.push({
      professional_id: pid,
      display_name: p.display_name,
      photo_url: p.photo_url,
      bio: p.bio,
      specialties: jsonArray(p.specialties),
      branch_ids: brIds,
      council: showHealthReg ? p.council : null,
      registration_number: showHealthReg ? p.registration_number : null,
      registration_uf: showHealthReg ? p.registration_uf : null,
      portfolio: portfolioRows
        .filter((ph) => ph.professional_id.equals(p.professional_id))
        .map((ph) => ({ photo_id: binToUuid(ph.photo_id), url: ph.url, caption: ph.caption })),
    });
  }
  return { items };
}
