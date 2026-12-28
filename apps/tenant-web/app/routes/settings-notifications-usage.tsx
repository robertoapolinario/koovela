/* eslint-disable i18next/no-literal-string */
import { useEffect, useState, type FormEvent } from 'react';
import { apiBaseFromHost } from '@koovela/sdk';

export function meta() {
  return [{ title: 'Avisos e lembretes · Koovela' }];
}

interface UsageRow {
  channel: string;
  sent_count: number;
  billable_count: number;
  quota_limit?: number;
}

interface ReminderSettingsPayload {
  reminders_minutes_before: number[];
  quiet_hours: { start: string; end: string };
  short_note: string | null;
  discreet_service_ids: string[];
}

const REMINDER_PRESETS: readonly { readonly minutes: number; readonly label: string }[] = [
  { minutes: 2880, label: '48 h antes' },
  { minutes: 1440, label: '24 h antes' },
  { minutes: 180, label: '3 h antes' },
  { minutes: 120, label: '2 h antes' },
  { minutes: 60, label: '1 h antes' },
  { minutes: 30, label: '30 min antes' },
];

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function baseUrl(): string {
  return typeof window !== 'undefined'
    ? apiBaseFromHost(window.location.hostname, window.location.protocol)
    : '';
}

/**
 * T051 (spec 011, REQ-NOT-010/013/032/063): P26b — Configuração de lembretes e consumo do mês por canal.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (P26b, 94:320).
 */
export default function TenantNotificationUsagePage() {
  const [rows, setRows] = useState<UsageRow[]>([]);
  const [loading, setLoading] = useState(true);

  const [reminders, setReminders] = useState<number[]>([1440, 120]);
  const [quietStart, setQuietStart] = useState('21:00');
  const [quietEnd, setQuietEnd] = useState('08:00');
  const [shortNote, setShortNote] = useState('');
  const [discreetIdsText, setDiscreetIdsText] = useState('');
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'error'; message: string } | null>(null);

  useEffect(() => {
    const base = baseUrl();
    void fetch(`${base}/v1/tenant/notification-usage`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { items?: UsageRow[] } | null) => {
        if (data?.items && Array.isArray(data.items)) setRows(data.items);
      })
      .catch(() => {})
      .finally(() => setLoading(false));

    void fetch(`${base}/v1/tenant/notification-settings`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { settings?: ReminderSettingsPayload } | null) => {
        const s = data?.settings;
        if (!s) return;
        setReminders(s.reminders_minutes_before ?? []);
        setQuietStart(s.quiet_hours?.start ?? '21:00');
        setQuietEnd(s.quiet_hours?.end ?? '08:00');
        setShortNote(s.short_note ?? '');
        setDiscreetIdsText((s.discreet_service_ids ?? []).join(', '));
      })
      .catch(() => {})
      .finally(() => setSettingsLoading(false));
  }, []);

  function toggleReminder(minutes: number) {
    setFeedback(null);
    setReminders((prev) => {
      if (prev.includes(minutes)) return prev.filter((m) => m !== minutes);
      if (prev.length >= 3) return prev;
      return [...prev, minutes].sort((a, b) => b - a);
    });
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);

    const parsedIds = discreetIdsText
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const invalidId = parsedIds.find((id) => !UUID_REGEX.test(id));
    if (invalidId) {
      setFeedback({ type: 'error', message: `ID de serviço inválido: ${invalidId}` });
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(`${baseUrl()}/v1/tenant/notification-settings`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          reminders_minutes_before: reminders,
          quiet_hours: { start: quietStart, end: quietEnd },
          short_note: shortNote.trim(),
          discreet_service_ids: parsedIds,
        }),
      });
      if (!res.ok) {
        setFeedback({ type: 'error', message: 'Não foi possível salvar a configuração de lembretes.' });
        return;
      }
      setFeedback({ type: 'ok', message: 'Configuração de lembretes salva.' });
    } catch {
      setFeedback({ type: 'error', message: 'Erro de rede ao salvar a configuração.' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <main data-screen-code="P26b" className="mx-auto max-w-2xl px-4 py-6 space-y-8">
      <header>
        <h1 className="text-2xl font-bold">Avisos e lembretes</h1>
        <p className="text-sm text-neutral-600">
          Configure os lembretes enviados aos clientes e acompanhe o consumo do mês por canal.
        </p>
      </header>

      <section aria-labelledby="reminders-heading" className="space-y-4 rounded-lg border p-4">
        <div>
          <h2 id="reminders-heading" className="text-lg font-semibold">
            Configuração de lembretes
          </h2>
          <p className="text-sm text-neutral-600">
            Escolha até 3 antecedências, o horário de silêncio e a nota curta exibida nos avisos.
          </p>
        </div>

        {settingsLoading ? (
          <p className="text-sm text-neutral-600">Carregando configuração...</p>
        ) : (
          <form onSubmit={handleSave} className="space-y-4">
            <fieldset className="space-y-2">
              <legend className="text-sm font-medium">Quando enviar (máximo de 3)</legend>
              <div className="flex flex-wrap gap-2">
                {REMINDER_PRESETS.map((preset) => {
                  const selected = reminders.includes(preset.minutes);
                  const disabled = !selected && reminders.length >= 3;
                  return (
                    <button
                      key={preset.minutes}
                      type="button"
                      aria-pressed={selected}
                      disabled={disabled}
                      onClick={() => toggleReminder(preset.minutes)}
                      className={`rounded-md border px-3 py-1.5 text-sm ${
                        selected ? 'border-neutral-900 bg-neutral-900 text-white' : 'bg-white text-neutral-800'
                      } ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <div className="grid grid-cols-2 gap-4">
              <label className="block space-y-1 text-sm">
                <span className="font-medium">Início do silêncio</span>
                <input
                  type="time"
                  value={quietStart}
                  onChange={(e) => setQuietStart(e.target.value)}
                  required
                  className="w-full rounded-md border px-3 py-1.5"
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span className="font-medium">Fim do silêncio</span>
                <input
                  type="time"
                  value={quietEnd}
                  onChange={(e) => setQuietEnd(e.target.value)}
                  required
                  className="w-full rounded-md border px-3 py-1.5"
                />
              </label>
            </div>

            <label className="block space-y-1 text-sm">
              <span className="font-medium">Nota curta nos lembretes (até 140 caracteres)</span>
              <textarea
                value={shortNote}
                onChange={(e) => setShortNote(e.target.value)}
                maxLength={140}
                rows={2}
                placeholder="Ex.: Chegue com 10 minutos de antecedência."
                className="w-full rounded-md border px-3 py-1.5"
              />
              <span className="text-xs text-neutral-500">{shortNote.length}/140</span>
            </label>

            <label className="block space-y-1 text-sm">
              <span className="font-medium">Serviços discretos (IDs separados por vírgula)</span>
              <input
                type="text"
                value={discreetIdsText}
                onChange={(e) => setDiscreetIdsText(e.target.value)}
                placeholder="Opcional: omite o nome do serviço no aviso"
                className="w-full rounded-md border px-3 py-1.5"
              />
            </label>

            {feedback && (
              <p
                role="status"
                className={`text-sm ${feedback.type === 'ok' ? 'text-green-700' : 'text-red-700'}`}
              >
                {feedback.message}
              </p>
            )}

            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
            >
              {saving ? 'Salvando...' : 'Salvar configuração'}
            </button>
          </form>
        )}
      </section>

      <section aria-labelledby="usage-heading" className="space-y-3">
        <h2 id="usage-heading" className="text-lg font-semibold">
          Consumo de avisos do mês
        </h2>

        {loading ? (
          <p className="text-sm text-neutral-600">Carregando consumo...</p>
        ) : rows.length === 0 ? (
          <p className="rounded-lg border p-4 text-sm text-neutral-600">
            Nenhum envio registrado neste mês.
          </p>
        ) : (
          <table className="w-full border-collapse rounded-lg border text-sm">
            <thead>
              <tr className="border-b bg-neutral-50 text-left">
                <th className="p-3 font-semibold">Canal</th>
                <th className="p-3 font-semibold">Enviados</th>
                <th className="p-3 font-semibold">Faturáveis</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.channel} className="border-b">
                  <td className="p-3 uppercase">{r.channel}</td>
                  <td className="p-3">{r.sent_count}</td>
                  <td className="p-3">{r.billable_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
