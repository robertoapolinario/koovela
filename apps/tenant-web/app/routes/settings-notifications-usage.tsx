/* eslint-disable i18next/no-literal-string */
import { useEffect, useState } from 'react';
import { apiBaseFromHost } from '@koovela/sdk';

export function meta() {
  return [{ title: 'Consumo de avisos · Koovela' }];
}

interface UsageRow {
  channel: string;
  sent_count: number;
  billable_count: number;
  quota_limit?: number;
}

/**
 * T051 (spec 011, REQ-NOT-063): P26 — Consumo do mês por canal no painel do tenant.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (P26).
 */
export default function TenantNotificationUsagePage() {
  const [rows, setRows] = useState<UsageRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const base =
      typeof window !== 'undefined'
        ? apiBaseFromHost(window.location.hostname, window.location.protocol)
        : '';
    void fetch(`${base}/v1/tenant/notification-usage`, { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { items?: UsageRow[] } | null) => {
        if (data?.items && Array.isArray(data.items)) setRows(data.items);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  return (
    <main data-screen-code="P26-usage" className="mx-auto max-w-2xl px-4 py-6 space-y-4">
      <header>
        <h1 className="text-2xl font-bold">Consumo de avisos do mês</h1>
        <p className="text-sm text-neutral-600">
          Acompanhe o volume enviado e faturável por canal.
        </p>
      </header>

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
    </main>
  );
}
