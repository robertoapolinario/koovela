import { PlatformErrors } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { BusinessView } from '../clients/ports.ts';
import type { EngagementSpaces } from '../tenant-db.ts';

export interface ReviewSettings {
  readonly business_id: string;
  /** O que vale agora: em saúde é sempre `false`, qualquer que seja a escolha guardada. */
  readonly show_reviews_on_page: boolean;
  /** Saúde: as avaliações são sempre privadas e a escolha não se aplica (REQ-AVA-011). */
  readonly always_private: boolean;
}

const view = (b: BusinessView, chosen: boolean): ReviewSettings => ({
  business_id: b.business_id,
  show_reviews_on_page: chosen && !b.health_restrictions,
  always_private: b.health_restrictions,
});

/** "Mostrar avaliações na página", por negócio (REQ-AVA-010). Sem escolha guardada, aparecem. */
export async function listReviewSettings(spaces: EngagementSpaces, tenantId: string, businesses: readonly BusinessView[]): Promise<ReviewSettings[]> {
  const rows = await spaces.tenant(tenantId).selectFrom('engagement_review_settings').select(['business_id', 'show_reviews_on_page']).execute();
  const chosen = new Map(rows.map((r) => [binToUuid(r.business_id), Boolean(r.show_reviews_on_page)]));
  return businesses.map((b) => view(b, chosen.get(b.business_id) ?? true));
}

export async function saveReviewSettings(
  spaces: EngagementSpaces,
  tenantId: string,
  businesses: readonly BusinessView[],
  input: { readonly business_id: string; readonly show_reviews_on_page: boolean },
  now: Date,
): Promise<ReviewSettings> {
  const business = businesses.find((b) => b.business_id === input.business_id);
  if (!business) throw PlatformErrors.notFound();
  const set = { show_reviews_on_page: input.show_reviews_on_page, updated_at: now };
  await spaces.tenant(tenantId).insertInto('engagement_review_settings').values({ business_id: uuidToBin(input.business_id), ...set }).onDuplicateKeyUpdate(set).execute();
  return view(business, input.show_reviews_on_page);
}
