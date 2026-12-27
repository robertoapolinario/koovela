import { loadKeys } from '@koovela/platform-config';
import { AppError } from '@koovela/platform-errors';
import { intervalLimiter, lookupCep as lookupCepGeo, redisSpacingLock } from '@koovela/platform-geo';
import { s3Store, type ObjectStore } from '@koovela/platform-media';
import type { TenancyCrypto } from './crypto.ts';
import type { Spaces } from './tenant-db.ts';
import type { BusinessApi } from './http/business.ts';
import { createBusiness, listBusinesses, loadBusiness, publishBusiness, readinessOf, unpublishBusiness, updateBusiness } from './business/business.ts';
import { getDepositRange, setDepositRange } from './business/health-deposit.ts';
import { uploadBusinessMedia } from './business/media.ts';
import { cloudflarePurger, type Purger } from './business/purge.ts';
import { qrPdf, qrSvg } from './business/qr.ts';
import { changeBranchState, cloneBranch, createBranch, getBranch, listBranches, updateBranch } from './branches/branches.ts';
import { nominatimGeocoder, type Geocoder } from './branches/address.ts';
import { lookupCnpj } from './client-profile/cnpj.ts';
import { formatConsentDocument, getProfile, upsertProfile } from './client-profile/profile.ts';
import { acceptTerms, currentTerms, publishTermsDocument, termsPending } from './client-profile/terms.ts';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import { getHolidaySuggestions, getOpeningHours, readHours, setOpeningHours, type OutsideCounter } from './hours/hours.ts';
import { progressFor, startOnboarding } from './onboarding/orchestrator.ts';
import { identityOwnerGranter, type OwnerGranter } from './onboarding/owner.ts';
import { publicBusiness } from './public/business.ts';
import { publicLink, siteBase } from './public/site.ts';
import { countVisit, pageVisits, redisCounter, type Counter } from './public/visits.ts';
import { checkSlug } from './slugs/registry.ts';
import { supportChangeSlug } from './slugs/support-change.ts';
import { sharedRedis } from './redis.ts';
import { binToUuid, redisKey, runWithTenant, uuidToBin } from '@koovela/platform-tenancy';

/**
 * Implementação da API da spec 005 sobre o domínio, com as dependências reais (geocodificação, mídia,
 * purge, Redis, `identity`) vindas da configuração; os testes injetam as suas.
 */
export interface ApiDeps {
  readonly spaces: Spaces;
  readonly crypto: () => Promise<TenancyCrypto>;
  readonly geocoder?: Geocoder;
  readonly store?: ObjectStore;
  readonly purge?: Purger;
  readonly counter?: Counter;
  readonly grantOwner?: OwnerGranter;
  readonly outside?: OutsideCounter;
  readonly lookupCnpj?: (cnpj: string) => ReturnType<typeof lookupCnpj>;
  readonly lookupCep?: (cep: string) => ReturnType<typeof lookupCepGeo>;
  readonly env?: string;
  readonly cdnBaseUrl?: string;
  readonly maxBytes?: number;
  readonly dropTermsCache?: (tenantId: string) => Promise<unknown>;
  readonly dropSlugCache?: (keys: string[]) => Promise<unknown>;
}

const dropTermsCache = async (tenantId: string) => {
  const r = await sharedRedis();
  return runWithTenant(tenantId, () => r.del(redisKey('terms')).catch(() => 0));
};

const dropSlugCache = async (keys: string[]) => {
  if (!keys.length) return 0;
  try {
    const r = await sharedRedis();
    return await r.unlink(...keys).catch(() => 0);
  } catch {
    return 0;
  }
};

type Cfg = Record<string, string | number | boolean | undefined>;
let cfg: Cfg | undefined;
const config = (): Cfg =>
  (cfg ??= loadKeys(['KOOVELA_ENV', 'BRASILAPI_BASE_URL', 'NOMINATIM_BASE_URL', 'NOMINATIM_USER_AGENT', 'CLOUDFLARE_PURGE_TOKEN', 'CLOUDFLARE_ZONE_ID', 'CDN_BASE_URL', 'MEDIA_MAX_BYTES', 'MEDIA_S3_ENDPOINT', 'MEDIA_BUCKET', 'MEDIA_S3_KEY_ID', 'MEDIA_S3_SECRET']) as Cfg);

export function geocoderFromConfig(): Geocoder {
  const c = config();
  let lock: ReturnType<typeof redisSpacingLock> | undefined;
  void sharedRedis().then((r) => (lock = redisSpacingLock(r as never, 'geo:nominatim:lock')));
  const limiter = intervalLimiter(1000, { tryAcquire: (ms) => (lock ? lock.tryAcquire(ms) : Promise.resolve(true)) });
  return nominatimGeocoder({
    baseUrl: String(c.NOMINATIM_BASE_URL),
    userAgent: String(c.NOMINATIM_USER_AGENT),
    limiter,
    cache: { get: async (k) => (await sharedRedis()).get(k), set: async (k, v, ttl) => (await sharedRedis()).set(k, v, 'EX', ttl) },
  });
}

export function businessApi(d: ApiDeps): BusinessApi {
  const c = () => config();
  const geocoder = () => d.geocoder ?? (geo ??= geocoderFromConfig());
  let geo: Geocoder | undefined;
  const purge: Purger = d.purge ?? ((urls) => cloudflarePurger({ token: c().CLOUDFLARE_PURGE_TOKEN as string | undefined, zoneId: c().CLOUDFLARE_ZONE_ID as string | undefined })(urls));
  const counter = async () => d.counter ?? redisCounter((await sharedRedis()) as never);
  const env = () => d.env ?? String(c().KOOVELA_ENV);
  const store = () => d.store ?? s3Store({ endpoint: c().MEDIA_S3_ENDPOINT as string | undefined, bucket: String(c().MEDIA_BUCKET), accessKeyId: c().MEDIA_S3_KEY_ID as string | undefined, secretAccessKey: c().MEDIA_S3_SECRET as string | undefined });
  const tenantOf = (tenantId: string) => d.spaces.tenant(tenantId);
  const bdeps = (tenantId: string) => ({ platform: d.spaces.platform, projections: d.spaces.projections, tenant: tenantOf(tenantId), dropSlugCache: d.dropSlugCache ?? dropSlugCache, purge });
  const brdeps = async (tenantId: string) => ({ ...bdeps(tenantId), crypto: await d.crypto(), geocoder: geocoder() });
  const onboardingDeps = async () => ({ spaces: d.spaces, crypto: await d.crypto(), geocoder: geocoder(), grantOwner: d.grantOwner ?? identityOwnerGranter() });

  return {
    startOnboarding: async (actor, idem, input) => ({ ...(await startOnboarding(await onboardingDeps(), actor, idem, input)) }),
    progress: async (accountId) => ({ ...(await progressFor({ spaces: d.spaces }, accountId)) }),
    async verticals() {
      const rows = await d.spaces.platform.selectFrom('tenancy_vertical').selectAll().where('enabled', '=', true).orderBy('cluster').orderBy('category').execute();
      return rows.map((v) => ({ vertical_code: v.vertical_code, cluster: v.cluster, category: v.category, customer_label: ((typeof v.vocabulary === 'string' ? JSON.parse(v.vocabulary) : v.vocabulary) as { customer_label: string }).customer_label, price_display: v.price_display }));
    },
    cep: async (cep) => {
      const r = await (d.lookupCep ?? ((x: string) => lookupCepGeo(x, { baseUrl: String(c().BRASILAPI_BASE_URL) })))(cep);
      return r ? { ...r } : null;
    },
    checkSlug: async (slug) => ({ ...(await checkSlug(d.spaces.platform, slug)) }),
    getProfile: async (k) => ({ ...(await getProfile(tenantOf(k.tenantId), await d.crypto(), k.tenantId)) }),
    upsertProfile: async (k, i) => ({ ...(await upsertProfile({ tenant: tenantOf(k.tenantId), crypto: await d.crypto() }, k, i)) }),
    lookupCnpj: async (cnpj) => {
      const r = await (d.lookupCnpj ?? ((x: string) => lookupCnpj(x, { baseUrl: String(c().BRASILAPI_BASE_URL) })))(cnpj);
      return r ? { ...r } : null;
    },
    termsPending: (tenantId) => termsPending(d.spaces.platform, tenantOf(tenantId)),
    terms: async (k) => (await currentTerms(d.spaces.platform, tenantOf(k.tenantId))).map((x) => ({ ...x })),
    acceptTerms: async (k, i) => {
      const r = await acceptTerms({ platform: d.spaces.platform, tenant: tenantOf(k.tenantId), crypto: await d.crypto() }, k, i);
      // O gateway relê o estado dos termos no próximo acesso (cache `t:{tenant}:terms`).
      await (d.dropTermsCache ?? dropTermsCache)(k.tenantId);
      return { ...r };
    },
    listBusinesses: async (k) => (await listBusinesses(tenantOf(k.tenantId))).map((x) => ({ ...x })),
    createBusiness: async (k, i) => ({ ...(await createBusiness(bdeps(k.tenantId), k, i)) }),
    updateBusiness: async (k, id, p) => ({ ...(await updateBusiness(bdeps(k.tenantId), k, id, p)) }),
    readiness: async (k, id) => {
      await loadBusiness(tenantOf(k.tenantId), id);
      return { ...(await readinessOf(tenantOf(k.tenantId), id)) };
    },
    publish: async (k, id) => ({ ...(await publishBusiness(bdeps(k.tenantId), k, id)) }),
    unpublish: (k, id) => unpublishBusiness(bdeps(k.tenantId), k, id),
    uploadMedia: async (k, id, kind, body) => ({ ...(await uploadBusinessMedia({ tenant: tenantOf(k.tenantId), store: store(), cdnBaseUrl: d.cdnBaseUrl ?? String(c().CDN_BASE_URL), maxBytes: d.maxBytes ?? Number(c().MEDIA_MAX_BYTES), purge }, k, id, kind, body)) }),
    async qr(k, id, branchId, format) {
      const b = await loadBusiness(tenantOf(k.tenantId), id);
      let branchSlug: string | null = null;
      let branchName: string | null = null;
      if (branchId) {
        const br = await getBranch({ tenant: tenantOf(k.tenantId), crypto: await d.crypto() }, k, branchId);
        if (br.business_id !== id) throw new AppError('platform.not_found', 404);
        branchSlug = br.slug;
        branchName = br.name;
      }
      const link = publicLink(siteBase(env()), b.slug, branchSlug, 'qr');
      const name = `qr-${b.slug}${branchSlug ? `-${branchSlug}` : ''}`;
      return format === 'pdf'
        ? { body: await qrPdf(link, b.name, branchName), contentType: 'application/pdf', filename: `${name}.pdf`, link }
        : { body: await qrSvg(link), contentType: 'image/svg+xml', filename: `${name}.svg`, link };
    },
    visits: async (k, id, from, to) => {
      await loadBusiness(tenantOf(k.tenantId), id);
      return { ...(await pageVisits(tenantOf(k.tenantId), id, from, to)) };
    },
    listBranches: async (k, businessId) => (await listBranches({ tenant: tenantOf(k.tenantId), crypto: await d.crypto() }, k, businessId)).map((x) => ({ ...x })),
    createBranch: async (k, i) => ({ ...(await createBranch(await brdeps(k.tenantId), k, i)) }),
    updateBranch: async (k, id, p) => ({ ...(await updateBranch(await brdeps(k.tenantId), k, id, p)) }),
    cloneBranch: async (k, id, name) => ({ ...(await cloneBranch(await brdeps(k.tenantId), k, id, { name })) }),
    changeBranchState: async (k, id, to) => ({ ...(await changeBranchState(await brdeps(k.tenantId), k, id, to)) }),
    getHours: async (k, id) => ({ ...(await getOpeningHours(tenantOf(k.tenantId), k, id)) }),
    setHours: async (k, id, h) => ({ ...(await setOpeningHours({ tenant: tenantOf(k.tenantId), ...(d.outside ? { outside: d.outside } : {}) }, k, id, h)) }),
    holidays: async (k, id, year) => (await getHolidaySuggestions(tenantOf(k.tenantId), k, id, year)).map((x) => ({ ...x })),
    publicBusiness: async (tenantId, slug, branch) => publicBusiness({ platform: d.spaces.platform, tenant: tenantOf(tenantId), crypto: await d.crypto() }, tenantId, slug, branch),
    async recordVisit(tenantId, slug, branch, src) {
      const t = tenantOf(tenantId);
      const b = await t.selectFrom('tenancy_business').select(['business_id', 'state']).where('slug', '=', slug).executeTakeFirst();
      if (!b || b.state !== 'published') return;
      const br = branch ? await t.selectFrom('tenancy_branch').select('branch_id').where('business_id', '=', b.business_id).where('slug', '=', branch).executeTakeFirst() : undefined;
      await countVisit(await counter(), tenantId, { businessId: binToUuid(b.business_id), branchId: br ? binToUuid(br.branch_id) : null, source: src });
    },
    depositRange: async () => {
      const r = await getDepositRange(d.spaces.platform);
      return r ? { ...r } : null;
    },
    setDepositRange: async (admin, i) => ({ ...(await setDepositRange(d.spaces.platform, admin, i)) }),
    publishTerms: (i) => publishTermsDocument(d.spaces.platform, i),
    async fakeEvent(i) {
      const env = createEnvelope({ event_type: i.eventType, data: i.data, correlation_id: newId(), actor: { type: 'system', id: 'koovela-cli' }, tenant_id: i.tenantId });
      await enqueue(tenantOf(i.tenantId) as never, 'tenancy', i.eventType.startsWith('catalog.') ? 'catalog.events' : 'workforce.events', env);
      return { event_id: env.event_id };
    },
    async internalBranchHours(tenantId, branchId) {
      const t = tenantOf(tenantId);
      const b = await t.selectFrom('tenancy_branch').select(['branch_id', 'timezone', 'hours_version']).where('branch_id', '=', uuidToBin(branchId)).executeTakeFirst();
      if (!b) throw new AppError('platform.not_found', 404);
      return { ...(await readHours(t, branchId, b.timezone, Number(b.hours_version))) };
    },
    async internalBusinessesSummary(tenantId) {
      const t = tenantOf(tenantId);
      const businesses = await t.selectFrom('tenancy_business').select(['business_id', 'name', 'slug', 'state', 'vertical_code', 'price_display', 'health_deposit_cents']).orderBy('created_at').execute();
      const branches = await t.selectFrom('tenancy_branch').select(['branch_id', 'business_id', 'name', 'slug', 'timezone', 'state']).orderBy('created_at').execute();
      const verticals = await d.spaces.platform.selectFrom('tenancy_vertical').select(['vertical_code', 'cluster', 'category', 'health_restrictions']).execute();
      const range = await getDepositRange(d.spaces.platform);
      const vertByCode = new Map(verticals.map((v) => [v.vertical_code, v]));
      return {
        items: businesses.map((biz) => {
          const id = binToUuid(biz.business_id);
          const v = vertByCode.get(biz.vertical_code);
          const healthRestricted = Boolean(Number(v?.health_restrictions ?? 0));
          const rawDeposit = biz.health_deposit_cents === null ? null : BigInt(biz.health_deposit_cents);
          const effectiveDepositCents =
            healthRestricted && rawDeposit !== null && range && rawDeposit >= range.min_cents && rawDeposit <= range.max_cents
              ? String(rawDeposit)
              : null;
          return {
            business_id: id,
            name: biz.name,
            slug: biz.slug,
            state: biz.state,
            vertical_code: biz.vertical_code,
            cluster: v?.cluster ?? 'beauty',
            category: v?.category ?? biz.vertical_code,
            health_restrictions: healthRestricted,
            ...(healthRestricted ? { health_deposit_cents: effectiveDepositCents } : {}),
            price_display: biz.price_display,
            branches: branches
              .filter((br) => binToUuid(br.business_id) === id)
              .map((br) => ({ branch_id: binToUuid(br.branch_id), name: br.name, slug: br.slug, timezone: br.timezone, state: br.state })),
          };
        }),
      };
    },
    async internalBusinessDocument(tenantId, businessId) {
      const t = tenantOf(tenantId);
      const biz = await t.selectFrom('tenancy_business').select(['business_id', 'name']).where('business_id', '=', uuidToBin(businessId)).executeTakeFirst();
      if (!biz) throw new AppError('platform.not_found', 404);
      const p = await t.selectFrom('tenancy_client_profile').select(['person_type', 'document']).where('tenant_id', '=', uuidToBin(tenantId)).executeTakeFirst();
      const crypto = await d.crypto();
      const raw = p?.document ? crypto.open('tenancy_client_profile.document', p.document) : null;
      const personType = p?.person_type ?? null;
      return {
        business_id: businessId,
        name: biz.name,
        person_type: raw && personType ? personType : null,
        document_formatted: raw && personType ? formatConsentDocument(personType, raw) : null,
        has_document: Boolean(raw && personType),
      };
    },
    supportChangeSlug: async (actor, i) => ({ ...(await supportChangeSlug({ spaces: d.spaces, purge }, actor, i)) }),
  };
}

export const businessIdBin = uuidToBin;
