/* eslint-disable no-restricted-globals -- link público do aviso: a credencial é o token do link, sem cookie nem CSRF */
/* eslint-disable i18next/no-literal-string */
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { apiBaseFromHost } from '@koovela/sdk';
import { Alert, Button, Field, Logo, Skeleton, StatusBadge } from '@koovela/ui-web';
import { localDateTimeToIsoWithZone } from '../lib/manage-link-tz.ts';

export function meta() {
  return [{ title: 'Gerenciar agendamento · Koovela' }];
}

interface ManagedAppointment {
  appointment_id: string;
  business_name: string | null;
  branch_name?: string | null;
  service_name: string | null;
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
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0, frame W30 (Link de gestão do agendamento, D1).
 */
export default function ManageLinkWeb() {
  const { token } = useParams<{ token: string }>();
  const [data, setData] = useState<ManagedAppointment | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [actionMode, setActionMode] = useState<'none' | 'reschedule' | 'cancel'>('none');
  const [otpCode, setOtpCode] = useState('');
  const [otpChallengeId, setOtpChallengeId] = useState<string | null>(null);
  const [otpPhoneMasked, setOtpPhoneMasked] = useState<string | null>(null);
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

  const handleRequestOtp = async () => {
    if (!token) return;
    setSubmitting(true);
    setStatusMsg(null);
    setError(null);
    try {
      const res = await fetch(`${apiBase()}/v1/a/${encodeURIComponent(token)}/otp/request`, {
        method: 'POST',
      });
      if (res.status === 429) throw new Error(((await res.json()) as { detail?: string }).detail ?? 'Aguarde um minuto para pedir outro código.');
      if (!res.ok) throw new Error('Não foi possível enviar o código de verificação.');
      const body = (await res.json()) as { challenge_id: string; phone_masked: string };
      setOtpChallengeId(body.challenge_id);
      setOtpPhoneMasked(body.phone_masked);
      setStatusMsg(`Código enviado para ${body.phone_masked}.`);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao enviar código de verificação.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleOtpAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || actionMode === 'none') return;
    if (!otpChallengeId) {
      setError('Solicite o código de verificação antes de confirmar.');
      return;
    }
    setSubmitting(true);
    setStatusMsg(null);
    setError(null);
    try {
      const startIsoWithTz =
        actionMode === 'reschedule' && newStartsAt
          ? localDateTimeToIsoWithZone(newStartsAt, data?.timezone || 'America/Sao_Paulo')
          : '';
      const payload =
        actionMode === 'reschedule'
          ? { otp_challenge_id: otpChallengeId, code: otpCode.trim(), start: startIsoWithTz }
          : { otp_challenge_id: otpChallengeId, code: otpCode.trim() };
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
        setData((prev) => (prev ? { ...prev, state: 'REAGENDADO', starts_at: startIsoWithTz || prev.starts_at } : prev));
        setStatusMsg('Agendamento remarcado!');
      }
      setActionMode('none');
      setOtpCode('');
      setOtpChallengeId(null);
      setOtpPhoneMasked(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao processar solicitação.');
    } finally {
      setSubmitting(false);
    }
  };

  const active = data !== null && data.state !== 'CANCELADO_USUARIO' && data.state !== 'REAGENDADO';
  const when = data
    ? new Date(data.starts_at).toLocaleString('pt-BR', {
        timeZone: data.timezone || 'America/Sao_Paulo',
        dateStyle: 'full',
        timeStyle: 'short',
      })
    : '';

  return (
    <>
      <header className="kv-topbar">
        <p className="kv-brand">
          <Logo variant="positive" label="Koovela" />
        </p>
      </header>
      <main data-screen-code="W30" className="kv-form-page kv-manage-link">
        <h1>Gerenciar agendamento</h1>
        <p className="kv-muted">Confirme sua presença, remarque ou cancele sem precisar entrar na conta.</p>

        {loading ? <Skeleton shape="card" /> : null}
        {error ? <Alert tone="error" title={error} /> : null}
        {statusMsg ? <Alert tone="success" title={statusMsg} /> : null}

        {data ? (
          <section aria-labelledby="servico" className="kv-panel kv-stack">
            <div className="kv-row kv-manage-link-head">
              <h2 id="servico">{data.service_name ?? 'Seu atendimento'}</h2>
              {data.state === 'CANCELADO_USUARIO' ? (
                <StatusBadge status="cancelled" />
              ) : data.attendance_confirmed ? (
                <StatusBadge status="confirmed" />
              ) : null}
            </div>
            <p>
              {data.business_name}
              {data.branch_name ? ` · ${data.branch_name}` : ''}
            </p>
            {data.professional_name ? <p>Com {data.professional_name}</p> : null}
            <p>{when}</p>
          </section>
        ) : null}

        {data && data.state === 'REAGENDADO' ? (
          <Alert tone="info" title="Enviamos um novo link com o horário atualizado." />
        ) : null}

        {data && active && actionMode === 'none' ? (
          <div className="kv-stack">
            {!data.attendance_confirmed ? (
              <Button type="button" size="lg" disabled={submitting} onClick={() => void handleConfirmAttendance()}>
                Confirmar presença
              </Button>
            ) : null}
            <div className="kv-form-actions kv-manage-link-actions">
              {data.can_reschedule !== false ? (
                <Button type="button" variant="secondary" disabled={submitting} onClick={() => setActionMode('reschedule')}>
                  Remarcar
                </Button>
              ) : null}
              {data.can_cancel !== false ? (
                <Button type="button" variant="secondary" disabled={submitting} onClick={() => setActionMode('cancel')}>
                  Cancelar agendamento
                </Button>
              ) : null}
            </div>
            <Alert tone="info" title="Confirmar presença é imediato.">
              Para remarcar ou cancelar, enviamos um código de verificação para o contato do agendamento.
            </Alert>
          </div>
        ) : null}

        {actionMode !== 'none' ? (
          <form
            onSubmit={(e) => void handleOtpAction(e)}
            aria-label={actionMode === 'reschedule' ? 'Remarcar agendamento' : 'Cancelar agendamento'}
            className="kv-panel kv-stack"
          >
            <h2>{actionMode === 'reschedule' ? 'Confirmar remarcação' : 'Confirmar cancelamento'}</h2>
            {actionMode === 'reschedule' ? (
              <Field
                id="new-starts-at"
                label="Novo horário"
                type="datetime-local"
                required
                value={newStartsAt}
                onChange={(e) => setNewStartsAt(e.target.value)}
              />
            ) : null}
            <div className="kv-form-actions">
              <Button type="button" variant="secondary" disabled={submitting} onClick={() => void handleRequestOtp()}>
                {otpChallengeId ? 'Reenviar código' : 'Enviar código de verificação'}
              </Button>
            </div>
            {otpPhoneMasked ? (
              <p className="kv-muted">Enviado para {otpPhoneMasked}</p>
            ) : null}
            <Field
              id="otp-code"
              label="Código de verificação (OTP)"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              placeholder="000000"
              value={otpCode}
              onChange={(e) => setOtpCode(e.target.value)}
            />
            <div className="kv-form-actions">
              <Button type="submit" disabled={submitting}>
                {actionMode === 'reschedule' ? 'Confirmar remarcação' : 'Confirmar cancelamento'}
              </Button>
              <Button type="button" variant="secondary" onClick={() => setActionMode('none')}>
                Voltar
              </Button>
            </div>
          </form>
        ) : null}
      </main>
    </>
  );
}
