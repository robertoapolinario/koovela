/* eslint-disable i18next/no-literal-string */
import { useState } from 'react';
import { apiBaseFromHost } from '@koovela/sdk';
import { Button } from '@koovela/ui-web';

export function meta() {
  return [{ title: 'Modelos e política de canais · Gestão Koovela' }];
}

/**
 * T037 (spec 011, REQ-NOT-030): Telas do back-office para edição de modelos e política de canais.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (Gestão — modelos e política de canais).
 */
export default function AdminNotificationsPage() {
  const [templateCode, setTemplateCode] = useState('appointment_confirmed');
  const [channel, setChannel] = useState<'push' | 'sms' | 'email' | 'whatsapp'>('sms');
  const [bodyTemplate, setBodyTemplate] = useState(
    'Seu atendimento em {{business_name}} foi confirmado para {{starts_at}}.',
  );
  const [policyOrder, setPolicyOrder] = useState('push,sms,email,whatsapp');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const apiBase = () =>
    typeof window !== 'undefined'
      ? apiBaseFromHost(window.location.hostname, window.location.protocol)
      : '';

  const saveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    try {
      const res = await fetch(
        `${apiBase()}/v1/admin/notification/templates/${encodeURIComponent(templateCode)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ channel, locale: 'pt-BR', body: bodyTemplate }),
        },
      );
      if (res.ok) setStatusMsg('Nova versão do modelo publicada.');
      else setStatusMsg('Não foi possível publicar o modelo.');
    } finally {
      setSaving(false);
    }
  };

  const savePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg(null);
    try {
      const order = policyOrder
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch(`${apiBase()}/v1/admin/notification/channel-policy`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ order }),
      });
      if (res.ok) setStatusMsg('Política de canais atualizada.');
      else setStatusMsg('Não foi possível atualizar a política.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <main data-screen-code="G-notifications" className="mx-auto max-w-3xl px-4 py-6 space-y-6">
      <header>
        <h1 className="text-2xl font-bold">Modelos e política de canais</h1>
        <p className="text-sm text-neutral-600">
          Edite versões de modelos transacionais e a ordem padrão de entrega.
        </p>
      </header>

      {statusMsg && (
        <p role="status" className="rounded border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900">
          {statusMsg}
        </p>
      )}

      <form onSubmit={(e) => void saveTemplate(e)} className="rounded-lg border p-4 space-y-3">
        <h2 className="text-lg font-semibold">Editar modelo</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="tpl-code" className="block text-sm font-medium">
              Código do tipo
            </label>
            <input
              id="tpl-code"
              type="text"
              value={templateCode}
              onChange={(e) => setTemplateCode(e.target.value)}
              className="w-full rounded border px-3 py-2 text-sm"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="tpl-channel" className="block text-sm font-medium">
              Canal
            </label>
            <select
              id="tpl-channel"
              value={channel}
              onChange={(e) => setChannel(e.target.value as typeof channel)}
              className="w-full rounded border px-3 py-2 text-sm"
            >
              <option value="push">Push</option>
              <option value="sms">SMS</option>
              <option value="email">E-mail</option>
              <option value="whatsapp">WhatsApp</option>
            </select>
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="tpl-body" className="block text-sm font-medium">
            Texto do modelo (pt-BR)
          </label>
          <textarea
            id="tpl-body"
            rows={3}
            value={bodyTemplate}
            onChange={(e) => setBodyTemplate(e.target.value)}
            className="w-full rounded border px-3 py-2 text-sm"
          />
        </div>
        <Button type="submit" disabled={saving}>
          Publicar versão
        </Button>
      </form>

      <form onSubmit={(e) => void savePolicy(e)} className="rounded-lg border p-4 space-y-3">
        <h2 className="text-lg font-semibold">Política de canais</h2>
        <div className="space-y-1">
          <label htmlFor="policy-order" className="block text-sm font-medium">
            Ordem padrão (separada por vírgula)
          </label>
          <input
            id="policy-order"
            type="text"
            value={policyOrder}
            onChange={(e) => setPolicyOrder(e.target.value)}
            className="w-full rounded border px-3 py-2 text-sm"
          />
        </div>
        <Button type="submit" disabled={saving}>
          Salvar política
        </Button>
      </form>
    </main>
  );
}
