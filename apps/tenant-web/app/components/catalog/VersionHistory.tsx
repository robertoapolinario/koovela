import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { listServiceVersions, type ServiceVersionView } from '@koovela/sdk/catalog';

const brl = (cents: unknown) =>
  new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(cents ?? 0) / 100);

const fmtDate = (iso: string) =>
  new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));

export function VersionHistory({ serviceId }: { readonly serviceId: string }) {
  const [versions, setVersions] = useState<ServiceVersionView[]>([]);

  useEffect(() => {
    void listServiceVersions(serviceId)
      .then((r) => {
        if (r.status === 200) setVersions(r.data.items);
      })
      .catch(() => undefined);
  }, [serviceId]);

  return (
    <div className="kv-stack" data-testid="version-history">
      <h3>{t('catalog.version_history')}</h3>
      <ul className="kv-plain kv-stack">
        {versions.map((v) => (
          <li key={v.service_version_id} className="kv-device">
            <span>{t('catalog.version_row', { number: v.number, price: brl(v.price.amount_cents), duration: t('public.duration_min', { min: v.duration_min }) })}</span>
            <small className="kv-muted">
              {fmtDate(v.valid_from)} · {v.status}
            </small>
          </li>
        ))}
      </ul>
    </div>
  );
}
