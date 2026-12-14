/* eslint-disable i18next/no-literal-string */
import { useState } from 'react';
import { apiBaseFromHost } from '@koovela/sdk';
import { Button } from '@koovela/ui-web';

export function meta() {
  return [{ title: 'Avisos da operação · Koovela Pro' }];
}

/**
 * T045 (spec 011, REQ-NOT-043/050/051): KD5 — Preferências de avisos da equipe na web.
 * Avisos de segurança não podem ser desligados.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (KD5).
 */
export default function ProNotificationPreferencesWeb() {
  const [newBookingPush, setNewBookingPush] = useState(true);
  const [changesPush, setChangesPush] = useState(true);
  const [attendancePush, setAttendancePush] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const apiBase = () =>
    typeof window !== 'undefined'
      ? apiBaseFromHost(window.location.hostname, window.location.protocol)
      : '';

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`${apiBase()}/v1/pro/notification-preferences`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          new_booking_push: newBookingPush,
          changes_push: changesPush,
          attendance_push: attendancePush,
          security_alerts: true,
        }),
      });
      if (res.ok) setStatusMsg('Preferências salvas com sucesso.');
      else setStatusMsg('Não foi possível salvar as preferências.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <main data-screen-code="KD5-notifications" className="mx-auto max-w-2xl px-4 py-6 space-y-5">
      <header>
        <h1 className="text-2xl font-bold">Avisos da operação</h1>
        <p className="text-sm text-neutral-600">
          Configure os avisos em tempo real sobre seus atendimentos.
        </p>
      </header>

      <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
        <fieldset className="rounded-lg border p-4 space-y-3">
          <legend className="px-1 text-base font-semibold">Canais de aviso</legend>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={newBookingPush}
              onChange={(e) => setNewBookingPush(e.target.checked)}
            />
            <span>Novo agendamento (push)</span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={changesPush}
              onChange={(e) => setChangesPush(e.target.checked)}
            />
            <span>Cancelamento, remarcação ou troca</span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={attendancePush}
              onChange={(e) => setAttendancePush(e.target.checked)}
            />
            <span>Presença confirmada pelo cliente</span>
          </label>
          <label className="flex items-center gap-2 text-sm text-neutral-500">
            <input type="checkbox" checked={true} disabled={true} />
            <span>Avisos de segurança (obrigatório)</span>
          </label>
        </fieldset>

        {statusMsg && (
          <p role="status" className="text-sm font-medium text-emerald-700">
            {statusMsg}
          </p>
        )}

        <Button type="submit" disabled={saving}>
          {saving ? 'Salvando...' : 'Salvar preferências'}
        </Button>
      </form>
    </main>
  );
}
