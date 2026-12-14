/* eslint-disable i18next/no-literal-string */
import { useState } from 'react';
import { Button } from '@koovela/ui-web';

export interface PanelNotificationItem {
  id: string;
  title: string;
  body: string;
  created_at: string;
  read?: boolean;
}

/**
 * T045 (spec 011, REQ-NOT-050/051): Centro de avisos no painel do tenant.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (Centro de avisos — painel).
 */
export function NotificationCenter({
  items = [],
  onMarkAllRead,
}: {
  items?: PanelNotificationItem[];
  onMarkAllRead?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const unreadCount = items.filter((i) => !i.read).length;

  return (
    <div className="relative" data-component="NotificationCenter">
      <Button
        type="button"
        variant="secondary"
        aria-expanded={open}
        aria-label={`Central de avisos (${unreadCount} não lidos)`}
        onClick={() => setOpen((v) => !v)}
      >
        Avisos {unreadCount > 0 ? `(${unreadCount})` : ''}
      </Button>

      {open && (
        <section
          aria-label="Avisos recentes"
          className="absolute right-0 z-20 mt-2 w-80 rounded-lg border bg-white p-3 shadow-lg space-y-2"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Avisos da operação</h2>
            {onMarkAllRead && items.length > 0 && (
              <button
                type="button"
                onClick={onMarkAllRead}
                className="text-xs font-medium text-neutral-700 underline"
              >
                Marcar tudo como lido
              </button>
            )}
          </div>

          {items.length === 0 ? (
            <p className="text-xs text-neutral-500">Nenhum aviso recente.</p>
          ) : (
            <ul className="max-h-64 space-y-2 overflow-y-auto">
              {items.map((item) => (
                <li
                  key={item.id}
                  className={`rounded border p-2 text-xs ${!item.read ? 'border-neutral-900' : ''}`}
                >
                  <p className="font-semibold">{item.title}</p>
                  <p className="text-neutral-700">{item.body}</p>
                  <p className="text-neutral-400">
                    {new Date(item.created_at).toLocaleString('pt-BR')}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
