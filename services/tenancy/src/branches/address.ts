import { AppError } from '@koovela/platform-errors';
import { geocode, neighborhoodCentroid, normalizeCep, type Address, type GeoPoint, type GeocodeDeps, type Visibility } from '@koovela/platform-geo';

/**
 * Endereço da filial (spec 005, research R6; REQ-NEG-020/051; CONST IV): guardado cifrado (JSON 🔒),
 * com bairro, cidade e UF em claro (exibição pública e feriados). Coordenadas pelo Nominatim com
 * envio mínimo (sem complemento; sem número quando "só o bairro"); sem resultado, o ponto marcado no
 * mapa. "Só o bairro" expõe só o centróide do bairro; o ponto real fica para depois da confirmação.
 */
export interface AddressInput extends Address {
  readonly visibility?: Visibility | undefined;
  readonly geo_point?: GeoPoint | undefined;
}

export interface Geocoder {
  locate(a: Address, v: Visibility): Promise<GeoPoint | null>;
  centroid(a: Address): Promise<GeoPoint | null>;
}

export function nominatimGeocoder(deps: GeocodeDeps): Geocoder {
  return {
    locate: async (a, v) => {
      const r = await geocode(a, v, deps);
      return r.manual ? null : { lat: r.lat, lng: r.lng };
    },
    centroid: async (a) => {
      const r = await neighborhoodCentroid(a, deps);
      return r.manual ? null : { lat: r.lat, lng: r.lng };
    },
  };
}

export interface LocatedAddress {
  readonly sealedJson: string;
  readonly neighborhood: string | null;
  readonly city: string | null;
  readonly state: string | null;
  readonly visibility: Visibility;
  readonly point: GeoPoint;
  readonly publicPoint: GeoPoint;
}

const validPoint = (p?: GeoPoint | null): p is GeoPoint => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180;

export async function locateAddress(input: AddressInput, geocoder: Geocoder, seal: (json: string) => string): Promise<LocatedAddress> {
  const cep = normalizeCep(input.cep);
  if (!cep) throw new AppError('tenancy.cep_invalid', 422);
  const visibility: Visibility = input.visibility ?? 'full';
  const address: Address = { cep, street: input.street ?? null, number: input.number ?? null, complement: input.complement ?? null, neighborhood: input.neighborhood ?? null, city: input.city ?? null, state: input.state?.toUpperCase() ?? null };
  // Ponto manual (área rural, endereço sem número) vale sobre a geocodificação (edge case da spec).
  const point = validPoint(input.geo_point) ? input.geo_point : await geocoder.locate(address, visibility);
  if (!point) throw new AppError('tenancy.geocode_manual_required', 422);
  const publicPoint = visibility === 'neighborhood' ? ((await geocoder.centroid(address)) ?? roundPoint(point)) : point;
  return { sealedJson: seal(JSON.stringify(address)), neighborhood: address.neighborhood ?? null, city: address.city ?? null, state: address.state ?? null, visibility, point, publicPoint };
}

/** Sem centróide, o ponto público é arredondado (~1 km), nunca o real. */
export const roundPoint = (p: GeoPoint): GeoPoint => ({ lat: Math.round(p.lat * 100) / 100, lng: Math.round(p.lng * 100) / 100 });
