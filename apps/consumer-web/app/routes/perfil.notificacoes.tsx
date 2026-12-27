/* eslint-disable i18next/no-literal-string */
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { apiBaseFromHost } from '@koovela/sdk';
import {
  applyPreferences,
  PREFERENCE_SWITCHES,
  preferencesBody,
  type PreferenceGroup,
  type PreferencesPayload,
  type PreferenceSwitch,
} from '@koovela/sdk/notification-preferences';
import { Button } from '@koovela/ui-web';
import { OfferOptinSettings } from '../offer-optin.tsx';

export function meta() {
  return [{ title: 'Preferências de avisos · Koovela' }];
}

const DEFAULT_GROUPS: PreferenceGroup[] = [
  {
    group: 'essential',
    label: 'Agendamentos e confirmações',
    channels: { push: true, sms: true, email: true, whatsapp: false },
    browser: false,
  },
  {
    group: 'reminders',
    label: 'Lembretes de horário',
    channels: { push: true, sms: true, email: true, whatsapp: false },
    browser: false,
  },
  {
    group: 'post_service',
    label: 'Avaliações após atendimento',
    channels: { push: true, sms: true, email: true, whatsapp: false },
    browser: false,
  },
];

/**
 * T041 (spec 011, REQ-NOT-040): W20 — Preferências de notificação do consumidor na web.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (W20).
 */
export default function ConsumerNotificationPreferencesWeb() {
  const [search] = useSearchParams();
  const [groups, setGroups] = useState<PreferenceGroup[]>(DEFAULT_GROUPS);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const apiBase = () =>
    typeof window !== 'undefined'
      ? apiBaseFromHost(window.location.hostname, window.location.protocol)
      : '';

  useEffect(() => {
    void fetch(`${apiBase()}/v1/consumer/notification-preferences`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: PreferencesPayload | null) => setGroups((prev) => applyPreferences(prev, data)))
      .catch(() => {});
  }, []);

  const toggleChannel = (groupIdx: number, channel: PreferenceSwitch, value: boolean) => {
    setGroups((prev) =>
      prev.map((g, idx) => (idx === groupIdx ? { ...g, channels: { ...g.channels, [channel]: value } } : g)),
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`${apiBase()}/v1/consumer/notification-preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(preferencesBody(groups)),
      });
      if (res.ok) setStatusMsg('Preferências salvas com sucesso.');
      else setStatusMsg('Não foi possível salvar as preferências.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <main data-screen-code="W20" className="mx-auto max-w-2xl px-4 py-6 space-y-5">
      <header>
        <h1 className="text-2xl font-bold">Preferências de avisos</h1>
        <p className="text-sm text-neutral-600">
          Escolha os canais para cada tipo de aviso. Avisos essenciais permanecem na central.
        </p>
      </header>

      <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
        {groups.map((g, idx) => (
          <fieldset key={g.group} className="rounded-lg border p-4 space-y-3">
            <legend className="px-1 text-base font-semibold">{g.label}</legend>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {PREFERENCE_SWITCHES.map((ch) => (
                <label key={ch} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={g.channels[ch]}
                    onChange={(e) => toggleChannel(idx, ch, e.target.checked)}
                  />
                  <span>{ch.toUpperCase()}</span>
                </label>
              ))}
            </div>
          </fieldset>
        ))}

        {statusMsg && (
          <p role="status" className="text-sm font-medium text-emerald-700">
            {statusMsg}
          </p>
        )}

        <Button type="submit" disabled={saving}>
          {saving ? 'Salvando...' : 'Salvar preferências'}
        </Button>
      </form>

      <OfferOptinSettings unsubscribe={search.get('sair')} />
    </main>
  );
}
