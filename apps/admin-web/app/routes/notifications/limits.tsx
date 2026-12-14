/* eslint-disable i18next/no-literal-string */
import { useState } from 'react';
import { apiBaseFromHost } from '@koovela/sdk';
import { Button } from '@koovela/ui-web';

export function meta() {
  return [{ title: 'Limites e custos de avisos · Gestão Koovela' }];
}

/**
 * T051 (spec 011, REQ-NOT-062/063): Tela de limites e custos no back-office.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (Gestão — limites e custos).
 */
export default function AdminNotificationLimitsPage() {
  const [dailySmsMax, setDailySmsMax] = useState('500');
  const [failoverThreshold, setFailoverThreshold] = useState('10');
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
      const res = await fetch(`${apiBase()}/v1/admin/notification/limits`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          daily_sms_max: Number(dailySmsMax),
          failover_threshold_pct: Number(failoverThreshold),
        }),
      });
      if (res.ok) setStatusMsg('Limites atualizados.');
      else setStatusMsg('Não foi possível atualizar os limites.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <main data-screen-code="G-notifications-limits" className="mx-auto max-w-2xl px-4 py-6 space-y-5">
      <header>
        <h1 className="text-2xl font-bold">Limites e custos de avisos</h1>
        <p className="text-sm text-neutral-600">
          Defina tetos diários de SMS e o limiar de troca automática de provedor.
        </p>
      </header>

      <form onSubmit={(e) => void handleSave(e)} className="rounded-lg border p-4 space-y-4">
        <div className="space-y-1">
          <label htmlFor="daily-sms-max" className="block text-sm font-medium">
            Limite diário de SMS por tenant
          </label>
          <input
            id="daily-sms-max"
            type="number"
            min={0}
            value={dailySmsMax}
            onChange={(e) => setDailySmsMax(e.target.value)}
            className="w-full rounded border px-3 py-2 text-sm"
          />
        </div>
        <div className="space-y-1">
          <label htmlFor="failover-threshold" className="block text-sm font-medium">
            Taxa de falha para troca de provedor (%)
          </label>
          <input
            id="failover-threshold"
            type="number"
            min={1}
            max={100}
            value={failoverThreshold}
            onChange={(e) => setFailoverThreshold(e.target.value)}
            className="w-full rounded border px-3 py-2 text-sm"
          />
        </div>

        {statusMsg && (
          <p role="status" className="text-sm font-medium text-emerald-700">
            {statusMsg}
          </p>
        )}

        <Button type="submit" disabled={saving}>
          Salvar limites
        </Button>
      </form>
    </main>
  );
}
