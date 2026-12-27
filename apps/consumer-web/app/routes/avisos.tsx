/* eslint-disable i18next/no-literal-string */
import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { apiBaseFromHost } from '@koovela/sdk';
import { Button } from '@koovela/ui-web';

export function meta() {
  return [{ title: 'Central de avisos · Koovela' }];
}

interface InboxItem {
  inbox_item_id: string;
  title: string;
  body: string;
  type_code: string;
  /** Só nos pedidos de avaliação (spec 016): abre a W18. */
  manage_url?: string | null;
  created_at: string;
  read_at: string | null;
}

/**
 * T023 (spec 011, REQ-NOT-003): Central de avisos do consumidor na web + registro de Web Push.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (Central de avisos — web).
 */
export default function ConsumerInboxWeb() {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pushStatus, setPushStatus] = useState<'idle' | 'enabled' | 'unsupported'>('idle');

  const apiBase = () =>
    typeof window !== 'undefined'
      ? apiBaseFromHost(window.location.hostname, window.location.protocol)
      : '';

  const loadInbox = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${apiBase()}/v1/consumer/inbox`, { credentials: 'include' });
      if (!res.ok) throw new Error('Falha ao carregar avisos');
      const data = (await res.json()) as { items?: InboxItem[] };
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch {
      setError('Não foi possível carregar seus avisos.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInbox();
    if (typeof window !== 'undefined' && !('serviceWorker' in navigator && 'PushManager' in window)) {
      setPushStatus('unsupported');
    }
  }, []);

  const enableWebPush = async () => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator && 'PushManager' in window)) {
      setPushStatus('unsupported');
      return;
    }
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') return;
      const reg = await navigator.serviceWorker.register('/sw-push.js');
      const sub = await reg.pushManager.getSubscription();
      if (!sub) return;
      const res = await fetch(`${apiBase()}/v1/consumer/devices`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ channel: 'browser', token: JSON.stringify(sub.toJSON()) }),
      });
      if (res.ok) setPushStatus('enabled');
    } catch {
      // Silencioso: a central continua funcionando sem Web Push.
    }
  };

  return (
    <main data-screen-code="W21" className="mx-auto max-w-2xl px-4 py-6 space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Central de avisos</h1>
          <p className="text-sm text-neutral-600">
            Acompanhe confirmações, lembretes e atualizações dos seus atendimentos.
          </p>
        </div>
        {pushStatus === 'idle' && (
          <Button type="button" onClick={() => void enableWebPush()}>
            Ativar avisos no navegador
          </Button>
        )}
        {pushStatus === 'enabled' && (
          <span className="text-xs font-medium text-emerald-700" role="status">
            Avisos no navegador ativados
          </span>
        )}
      </header>

      {loading ? (
        <p className="text-sm text-neutral-600">Carregando avisos...</p>
      ) : error ? (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4 space-y-2">
          <p className="text-sm text-red-800">{error}</p>
          <Button type="button" onClick={() => void loadInbox()}>
            Tentar novamente
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p className="rounded-lg border p-4 text-sm text-neutral-600">
          Você ainda não tem avisos por aqui.
        </p>
      ) : (
        <ul className="space-y-3" aria-label="Lista de avisos">
          {items.map((item) => (
            <li
              key={item.inbox_item_id}
              className={`rounded-lg border p-4 space-y-1 ${!item.read_at ? 'border-neutral-900' : ''}`}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold">{item.title}</h2>
                {!item.read_at && (
                  <span className="text-xs font-semibold text-neutral-900">Novo</span>
                )}
              </div>
              <p className="text-sm text-neutral-800">{item.body}</p>
              {item.manage_url ? (
                <a className="kv-auth-link" href={item.manage_url}>
                  {t(item.type_code === 'waitlist_slot_available' ? 'waitlist.offer_open' : 'review.open')}
                </a>
              ) : null}
              <p className="text-xs text-neutral-500">
                {new Date(item.created_at).toLocaleString('pt-BR')}
              </p>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
