import type { RateLimiter } from './rate-limit.ts';

/**
 * Geocodificação pelo Nominatim (spec 005, research R6; REQ-NEG-051, CONST IV):
 *   - envio mínimo: a consulta nunca leva complemento; com `visibility = neighborhood` também não leva
 *     o número (só rua, bairro, cidade, UF e CEP);
 *   - cache por consulta (o mesmo endereço não volta ao Nominatim) e no máximo 1 requisição por segundo;
 *   - sem resultado ou com falha → `{ manual: true }`: o Proprietário marca o ponto no mapa;
 *   - `neighborhoodCentroid` dá o ponto público quando o endereço exato fica oculto.
 */
export interface Address {
  readonly cep: string;
  readonly street?: string | null | undefined;
  readonly number?: string | null | undefined;
  readonly complement?: string | null | undefined;
  readonly neighborhood?: string | null | undefined;
  readonly city?: string | null | undefined;
  readonly state?: string | null | undefined;
}
export type Visibility = 'full' | 'neighborhood';
export interface GeoPoint {
  readonly lat: number;
  readonly lng: number;
}
export type GeocodeResult = ({ readonly manual: false } & GeoPoint) | { readonly manual: true };

export interface GeoCache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<unknown>;
}

export interface GeocodeDeps {
  readonly baseUrl: string;
  readonly userAgent: string;
  readonly limiter: RateLimiter;
  readonly cache?: GeoCache | undefined;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

const CACHE_TTL = 30 * 24 * 3600;

/** Parâmetros enviados ao Nominatim: nunca o complemento; sem número quando oculto. */
export function geocodeQuery(a: Address, visibility: Visibility): Record<string, string> {
  const baseStreet = a.street?.trim() ?? '';
  const street = baseStreet ? (visibility === 'full' && a.number ? `${a.number} ${baseStreet}`.trim() : baseStreet) : '';
  const q: Record<string, string> = { country: 'Brasil', postalcode: a.cep };
  if (street) q.street = street;
  if (a.city) q.city = a.city;
  if (a.state) q.state = a.state;
  return q;
}

async function search(params: Record<string, string>, deps: GeocodeDeps): Promise<GeocodeResult> {
  const qs = new URLSearchParams({ ...params, format: 'jsonv2', limit: '1', countrycodes: 'br' });
  const key = `geo:nominatim:${qs.toString()}`;
  const hit = await deps.cache?.get(key).catch(() => null);
  if (hit) return JSON.parse(hit) as GeocodeResult;
  const f = deps.fetch ?? fetch;
  const out = await deps.limiter.run(async (): Promise<GeocodeResult> => {
    const res = await f(`${deps.baseUrl.replace(/\/$/, '')}/search?${qs.toString()}`, { headers: { 'user-agent': deps.userAgent, accept: 'application/json' }, signal: AbortSignal.timeout(deps.timeoutMs ?? 5000) }).catch(() => undefined);
    if (!res?.ok) return { manual: true };
    const rows = (await res.json().catch(() => [])) as { lat?: string; lon?: string }[];
    const r = rows[0];
    if (!r?.lat || !r.lon) return { manual: true };
    return { manual: false, lat: Number(r.lat), lng: Number(r.lon) };
  });
  if (!out.manual) await deps.cache?.set(key, JSON.stringify(out), CACHE_TTL).catch(() => undefined);
  return out;
}

export function geocode(address: Address, visibility: Visibility, deps: GeocodeDeps): Promise<GeocodeResult> {
  return search(geocodeQuery(address, visibility), deps);
}

/** Centróide do bairro (ponto público quando o endereço exato fica oculto). */
export function neighborhoodCentroid(address: Address, deps: GeocodeDeps): Promise<GeocodeResult> {
  const q: Record<string, string> = { country: 'Brasil' };
  if (address.neighborhood) q.street = address.neighborhood;
  if (address.city) q.city = address.city;
  if (address.state) q.state = address.state;
  if (!address.neighborhood) q.postalcode = address.cep;
  return search(q, deps);
}
