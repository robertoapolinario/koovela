/* eslint-disable i18next/no-literal-string */
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { apiBaseFromHost } from '@koovela/sdk';
import { Button } from '@koovela/ui-web';

export function meta() {
  return [{ title: 'Gerenciar agendamento · Koovela' }];
}

interface ManagedAppointment {
  appointment_id: string;
  business_name: string;
  branch_name?: string;
  service_name: string;
  professional_name?: string;
  starts_at: string;
  timezone: string;
  state: string;
  attendance_confirmed?: boolean;
  can_reschedule?: boolean;
  can_cancel?: boolean;
}

/**
 * T031 (spec 011, REQ-NOT-020/021/022): Página do link de gestão sem login.
 * Confirmar presença sem OTP; remarcar e cancelar com OTP em até 3 toques.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (Link de gestão — web).
 */
export default function ManageLinkWeb() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<ManagedAppointment | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [actionMode, setActionMode] = useState<'none' | 'reschedule' | 'cancel'>('none');
  const [otpCode, setOtpCode] = useState('');
  const [newStartsAt, setNewStartsAt] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const apiBase = () =>
    typeof window !== 'undefined'
      ? apiBaseFromHost(window.location.hostname, window.location.protocol)
      : '';

  useEffect(() => {
    if (!token) return;
    setLoading(true);
    setError(null);
    void fetch(`${apiBase()}/v1/a/${encodeURIComponent(token)}`)
      .then(async (res) => {
        if (res.status === 404) throw new Error('Link inválido ou expirado.');
        if (res.status === 429) throw new Error('Muitas tentativas. Aguarde alguns minutos.');
        if (!res.ok) throw new Error('Não foi possível carregar o agendamento.');
        return (await res.json()) as ManagedAppointment;
      })
      .then((body) => setData(body))
      .catch((err: unknown) =>
        setError(err instanceof Error ? err.message : 'Não foi possível carregar o agendamento.'),
      )
      .finally(() => setLoading(false));
  }, [token]);

  const handleConfirmAttendance = async () => {
    if (!token) return;
    setSubmitting(true);
    setStatusMsg(null);
    setError(null);
    try {
      const res = await fetch(`${apiBase()}/v1/a/${encodeURIComponent(token)}/confirm-attendance`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel: 'web_link' }),
      });
      if (!res.ok) throw new Error('Não foi possível confirmar a presença.');
      setData((prev) => (prev ? { ...prev, attendance_confirmed: true } : prev));
      setStatusMsg('Presença confirmada!');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao confirmar presença.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOtpAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || actionMode === 'none') return;
    setSubmitting(true);
    setStatusMsg(null);
    setError(null);
    try {
      const payload =
        actionMode === 'reschedule'
          ? { otp_code: otpCode.trim(), starts_at: newStartsAt }
          : { otp_code: otpCode.trim() };
      const res = await fetch(`${apiBase()}/v1/a/${encodeURIComponent(token)}/${actionMode}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        throw new Error(
          actionMode === 'reschedule'
            ? 'Código inválido ou horário indisponível.'
            : 'Código inválido ou não foi possível cancelar.',
        );
      }
      if (actionMode === 'cancel') {
        setData((prev) => (prev ? { ...prev, state: 'CANCELADO_USUARIO' } : prev));
        setStatusMsg('Agendamento cancelado.');
      } else {
        setData((prev) => (prev ? { ...prev, state: 'REAGENDADO', starts_at: newStartsAt || prev.starts_at } : prev));
        setStatusMsg('Agendamento remarcado!');
      }
      setActionMode('none');
      setOtpCode('');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao processar solicitação.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main data-screen-code="W-manage-link" className="mx-auto max-w-lg px-4 py-8 space-y-5">
      <header>
        <h1 className="text-2xl font-bold">Gerenciar agendamento</h1>
        <p className="text-sm text-neutral-600">
          Confirme sua presença, remarque ou cancele sem precisar entrar na conta.
        </p>
      </header>

      {loading && <p className="text-sm text-neutral-600">Carregando agendamento...</p>}

      {error && (
        <div role="alert" className="rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800">
          {error}
        </div>
      )}

      {statusMsg && (
        <div role="status" className="rounded-lg border border-emerald-300 bg-emerald-50 p-4 text-sm text-emerald-900">
          {statusMsg}
        </div>
      )}

      {data && (
        <section aria-label="Detalhes do agendamento" className="rounded-lg border p-4 space-y-2">
          <h2 className="text-lg font-semibold">{data.service_name}</h2>
          <p className="text-sm text-neutral-700">
            {data.business_name}
            {data.branch_name ? ` · ${data.branch_name}` : ''}
          </p>
          {data.professional_name && (
            <p className="text-sm text-neutral-700">Profissional: {data.professional_name}</p>
          )}
          <p className="text-sm font-medium">
            Horário:{' '}
            {new Date(data.starts_at).toLocaleString('pt-BR', {
              timeZone: data.timezone || 'America/Sao_Paulo',
            })}
          </p>
          <p className="text-xs text-neutral-600">
            Situação: {data.attendance_confirmed ? 'Presença confirmada' : data.state}
          </p>

          <div className="flex flex-wrap gap-2 pt-3">
            {!data.attendance_confirmed && data.state !== 'CANCELADO_USUARIO' && (
              <Button
                type="button"
                disabled={submitting}
                onClick={() => void handleConfirmAttendance()}
              >
                Confirmar presença
              </Button>
            )}
            {data.can_reschedule !== false && data.state !== 'CANCELADO_USUARIO' && (
              <Button
                type="button"
                variant="secondary"
                disabled={submitting}
                onClick={() => setActionMode('reschedule')}
              >
                Remarcar
              </Button>
            )}
            {data.can_cancel !== false && data.state !== 'CANCELADO_USUARIO' && (
              <Button
                type="button"
                variant="secondary"
                disabled={submitting}
                onClick={() => setActionMode('cancel')}
              >
                Cancelar agendamento
              </Button>
            )}
          </div>
        </section>
      )}

      {actionMode !== 'none' && (
        <form
          onSubmit={(e) => void handleOtpAction(e)}
          aria-label={actionMode === 'reschedule' ? 'Remarcar agendamento' : 'Cancelar agendamento'}
          className="rounded-lg border p-4 space-y-3"
        >
          <h2 className="text-base font-semibold">
            {actionMode === 'reschedule' ? 'Confirmar remarcação' : 'Confirmar cancelamento'}
          </h2>
          {actionMode === 'reschedule' && (
            <div className="space-y-1">
              <label htmlFor="new-starts-at" className="block text-sm font-medium">
                Novo horário
              </label>
              <input
                id="new-starts-at"
                type="datetime-local"
                required
                value={newStartsAt}
                onChange={(e) => setNewStartsAt(e.target.value)}
                className="w-full rounded-md border px-3 py-2 text-sm"
              />
            </div>
          )}
          <div className="space-y-1">
            <label htmlFor="otp-code" className="block text-sm font-medium">
              Código de verificação (OTP)
            </label>
            <input
              id="otp-code"
              type="text"
              inputMode="numeric"
              required
              placeholder="000000"
              value={otpCode}
              onChange={(e) => setOtpCode(e.target.value)}
              className="w-full rounded-md border px-3 py-2 text-sm"
            />
          </div>
          <div className="flex gap-2">
            <Button type="submit" disabled={submitting}>
              {actionMode === 'reschedule' ? 'Confirmar remarcação' : 'Confirmar cancelamento'}
            </Button>
            <Button type="button" variant="secondary" onClick={() => setActionMode('none')}>
              Voltar
            </Button>
          </div>
        </form>
      )}
    </main>
  );
}
