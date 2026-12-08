import { useEffect, useRef, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { lookupCep } from '@koovela/sdk/business';

export interface GeoPointValue {
  readonly lat: number;
  readonly lng: number;
}

export interface BranchAddressValue {
  readonly cep: string;
  readonly street: string;
  readonly number: string;
  readonly complement: string;
  readonly neighborhood: string;
  readonly city: string;
  readonly state: string;
  readonly geoPoint: GeoPointValue | null;
}

export const EMPTY_BRANCH_ADDRESS: BranchAddressValue = {
  cep: '',
  street: '',
  number: '',
  complement: '',
  neighborhood: '',
  city: '',
  state: '',
  geoPoint: null,
};

export function buildBranchAddressPayload(v: BranchAddressValue) {
  const cep = v.cep.replace(/\D/g, '');
  if (!cep) return undefined;
  const state = v.state.trim().toUpperCase();
  return {
    cep,
    ...(v.street.trim() ? { street: v.street.trim() } : {}),
    ...(v.number.trim() ? { number: v.number.trim() } : {}),
    ...(v.complement.trim() ? { complement: v.complement.trim() } : {}),
    ...(v.neighborhood.trim() ? { neighborhood: v.neighborhood.trim() } : {}),
    ...(v.city.trim() ? { city: v.city.trim() } : {}),
    ...(state.length === 2 ? { state } : {}),
    ...(v.geoPoint ? { geo_point: v.geoPoint } : {}),
  };
}

export function isManualGeocodeError(data: unknown): boolean {
  const d = data as { code?: unknown; type?: unknown } | undefined;
  return d?.code === 'tenancy.geocode_manual_required' || String(d?.type ?? '').includes('geocode-manual-required');
}

const DEFAULT_CENTER: GeoPointValue = { lat: -23.5614, lng: -46.6559 };

export function BranchAddressFields({
  value,
  onChange,
  showManualMap = false,
}: {
  readonly value: BranchAddressValue;
  readonly onChange: (next: BranchAddressValue) => void;
  readonly showManualMap?: boolean;
}) {
  const [cepHint, setCepHint] = useState<string>();
  const [mapOpen, setMapOpen] = useState(showManualMap);
  const [latText, setLatText] = useState(value.geoPoint ? String(value.geoPoint.lat) : '');
  const [lngText, setLngText] = useState(value.geoPoint ? String(value.geoPoint.lng) : '');
  const latestRef = useRef(value);
  latestRef.current = value;
  const mapRef = useRef<HTMLDivElement>(null);
  const markerRef = useRef<{ setLngLat(p: [number, number]): unknown; addTo(m: unknown): unknown } | null>(null);
  const mapObjRef = useRef<{ setCenter(p: [number, number]): void } | null>(null);

  useEffect(() => {
    if (showManualMap) setMapOpen(true);
  }, [showManualMap]);

  useEffect(() => {
    if (!value.geoPoint) return;
    setLatText(String(value.geoPoint.lat));
    setLngText(String(value.geoPoint.lng));
    if (markerRef.current && mapObjRef.current) {
      markerRef.current.setLngLat([value.geoPoint.lng, value.geoPoint.lat]);
      markerRef.current.addTo(mapObjRef.current);
    }
  }, [value.geoPoint]);

  useEffect(() => {
    if (!mapOpen || !mapRef.current) return;
    let alive = true;
    let map: { remove(): void } | undefined;
    void Promise.all([import('maplibre-gl'), import('maplibre-gl/dist/maplibre-gl.css')])
      .then(([ml]) => {
        if (!alive || !mapRef.current) return;
        const center = latestRef.current.geoPoint ?? DEFAULT_CENTER;
        try {
          const m = new ml.Map({
            container: mapRef.current,
            style: 'https://tiles.openfreemap.org/styles/liberty',
            center: [center.lng, center.lat],
            zoom: 14,
            attributionControl: { compact: true },
          });
          const markerColor = getComputedStyle(document.documentElement).getPropertyValue('--color-brand-terracota').trim();
          const marker = new ml.Marker(markerColor ? { color: markerColor } : undefined);
          if (latestRef.current.geoPoint) {
            marker.setLngLat([latestRef.current.geoPoint.lng, latestRef.current.geoPoint.lat]).addTo(m);
          }
          m.on('click', (ev: { lngLat: { lat: number; lng: number } }) => {
            const pt = { lat: Number(ev.lngLat.lat.toFixed(6)), lng: Number(ev.lngLat.lng.toFixed(6)) };
            marker.setLngLat([pt.lng, pt.lat]).addTo(m);
            setLatText(String(pt.lat));
            setLngText(String(pt.lng));
            onChange({ ...latestRef.current, geoPoint: pt });
          });
          map = m;
          mapObjRef.current = m;
          markerRef.current = marker;
        } catch {
          // Navegadores sem WebGL ainda permitem preencher latitude e longitude nos campos abaixo.
        }
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      mapObjRef.current = null;
      markerRef.current = null;
      map?.remove();
    };
  }, [mapOpen, onChange]);

  async function handleCepChange(raw: string) {
    const nextBase = { ...latestRef.current, cep: raw };
    onChange(nextBase);
    setCepHint(undefined);
    const digits = raw.replace(/\D/g, '');
    if (digits.length !== 8) return;
    const r = await lookupCep(digits).catch(() => undefined);
    if (!r) return;
    const status: number = r.status;
    if (status === 200 && r.data && typeof (r.data as { city?: unknown }).city === 'string') {
      const data = r.data as { street?: string | null; neighborhood?: string | null; city: string; state: string };
      onChange({
        ...latestRef.current,
        cep: raw,
        street: data.street ?? latestRef.current.street,
        neighborhood: data.neighborhood ?? latestRef.current.neighborhood,
        city: data.city,
        state: data.state,
      });
    } else if (status === 404 || status === 422) {
      setCepHint(t('business.address.cep_not_found'));
    }
  }

  function updateCoords(nextLat: string, nextLng: string) {
    setLatText(nextLat);
    setLngText(nextLng);
    if (!nextLat.trim() || !nextLng.trim()) {
      if (latestRef.current.geoPoint) onChange({ ...latestRef.current, geoPoint: null });
      return;
    }
    const lat = Number(nextLat);
    const lng = Number(nextLng);
    if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
      onChange({ ...latestRef.current, geoPoint: { lat, lng } });
    }
  }

  return (
    <div className="kv-stack">
      <Field label={t('business.address.cep')} name="cep" inputMode="numeric" maxLength={9} value={value.cep} onChange={(e) => void handleCepChange(e.target.value)} />
      {cepHint ? (
        <p className="kv-muted" role="status">
          {cepHint}
        </p>
      ) : null}
      <Field label={t('business.address.street')} name="street" value={value.street} onChange={(e) => onChange({ ...value, street: e.target.value })} />
      <Field label={t('business.address.number')} name="number" value={value.number} onChange={(e) => onChange({ ...value, number: e.target.value })} />
      <Field label={t('business.address.complement')} name="complement" value={value.complement} onChange={(e) => onChange({ ...value, complement: e.target.value })} />
      <Field label={t('business.address.neighborhood')} name="neighborhood" value={value.neighborhood} onChange={(e) => onChange({ ...value, neighborhood: e.target.value })} />
      <Field label={t('business.address.city')} name="city" value={value.city} onChange={(e) => onChange({ ...value, city: e.target.value })} />
      <Field label={t('business.address.state')} name="state" maxLength={2} value={value.state} onChange={(e) => onChange({ ...value, state: e.target.value.toUpperCase() })} />
      <div>
        <Button type="button" variant="secondary" aria-expanded={mapOpen} onClick={() => setMapOpen((open) => !open)}>
          {t('business.address.map_toggle')}
        </Button>
      </div>
      {mapOpen ? (
        <div className="kv-stack" data-testid="manual-geo-picker">
          <p className="kv-muted">{t('business.address.map_hint')}</p>
          <div ref={mapRef} className="kv-map" role="region" aria-label={t('business.address.map_label')} />
          <Field label={t('business.address.lat')} name="lat" type="number" step="any" min={-90} max={90} value={latText} onChange={(e) => updateCoords(e.target.value, lngText)} />
          <Field label={t('business.address.lng')} name="lng" type="number" step="any" min={-180} max={180} value={lngText} onChange={(e) => updateCoords(latText, e.target.value)} />
        </div>
      ) : null}
    </div>
  );
}
