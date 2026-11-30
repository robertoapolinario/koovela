import type { Kysely } from 'kysely';
import { uploadImage, type ObjectStore } from '@koovela/platform-media';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { TenantSchemaDb } from '../db.ts';
import { loadBusiness } from './business.ts';
import { publishEvent, type Caller } from './context.ts';
import { publicUrls, type Purger } from './purge.ts';

/**
 * Logo e capa (spec 005, T049; REQ-NEG-056): convertidas em AVIF e WebP em 3 larguras, sem metadados,
 * no R2 servido por `cdn.koovela.com`; o original não é guardado. Publicado → purge da página.
 */
export async function uploadBusinessMedia(
  deps: { readonly tenant: Kysely<TenantSchemaDb>; readonly store: ObjectStore; readonly cdnBaseUrl: string; readonly maxBytes: number; readonly purge?: Purger | undefined },
  c: Caller,
  businessId: string,
  kind: 'logo' | 'cover',
  body: Buffer,
) {
  const b = await loadBusiness(deps.tenant, businessId);
  const mediaId = newId();
  const up = await uploadImage({ store: deps.store, cdnBaseUrl: deps.cdnBaseUrl, maxBytes: deps.maxBytes }, { tenantId: c.tenantId, mediaId, body });
  const media = { ...((b.media ? (typeof b.media === 'string' ? JSON.parse(b.media) : b.media) : {}) as Record<string, unknown>), [kind]: up.urls };
  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .updateTable('tenancy_business')
      .set({ [kind === 'logo' ? 'logo_media_id' : 'cover_media_id']: uuidToBin(mediaId), media: JSON.stringify(media), updated_at: new Date() })
      .where('business_id', '=', uuidToBin(businessId))
      .execute();
    await publishEvent(trx, 'tenancy.business.updated.v1', { business_id: businessId, slug: b.slug, vertical_code: b.vertical_code, price_display: b.price_display, state: b.state }, c);
  });
  if (b.state === 'published') await deps.purge?.(publicUrls(b.slug));
  return { media_id: mediaId, kind, urls: up.urls };
}
