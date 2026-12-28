/* eslint-disable i18next/no-literal-string */
import { useCallback, useEffect, useState } from 'react';
import { apiBaseFromHost } from '@koovela/sdk';

interface StaffNotificationItem {
  readonly notification_id: string;
  readonly type_code: string;
  readonly title: string;
  readonly body: string;
  readonly created_at: string;
  readonly read_at: string | null;
}

export function meta() {
  return [{ title: 'Central de avisos · Koovela' }];
}

/**
 * P28 · Central de avisos da equipe (spec 011, REQ-NOT-050/051; Figma 94:926).
 * Lê os avisos persistidos em `/v1/tenant/notifications` e acompanha novidades por SSE.
 */
export default function NotificationsPage() {
  const [items, setItems] = useState<StaffNotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const apiBase = () =>
    typeof window !== 'undefined'
      ? apiBaseFromHost(window.location.hostname, window.location.protocol)
      : '';

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${apiBase()}/v1/tenant/notifications`, { credentials: 'include' });
      if (!res.ok) {
        setError('Não foi possível carregar os avisos.');
        return;
      }
      const data = (await res.json()) as { items?: StaffNotificationItem[] };
      setItems(Array.isArray(data.items) ? data.items : []);
      setError(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
    const source = new EventSource(`${apiBase()}/v1/tenant/notifications/stream`, { withCredentials: true });
    source.addEventListener('notification', (event) => {
      try {
        const incoming = JSON.parse((event as MessageEvent<string>).data) as StaffNotificationItem;
        setItems((prev) =>
          prev.some((p) => p.notification_id === incoming.notification_id) ? prev : [incoming, ...prev],
        );
      } catch {
        // Ignora evento malformado sem interromper a lista.
      }
    });
    return () => source.close();
  }, [load]);

  return (
    <section className="kv-stack" data-screen-code="P28">
      <h1>Central de avisos</h1>
      {loading ? <p className="kv-muted">Carregando...</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {!loading && !error && items.length === 0 ? (
        <p className="kv-muted">Nenhum aviso recente.</p>
      ) : null}
      <ul className="kv-plain kv-stack">
        {items.map((item) => (
          <li key={item.notification_id} className="kv-device" data-testid="notification-row">
            <div>
              <strong>{item.title}</strong>
              <p className="kv-muted">{item.body}</p>
            </div>
            <span className="kv-muted">{new Date(item.created_at).toLocaleString('pt-BR')}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
