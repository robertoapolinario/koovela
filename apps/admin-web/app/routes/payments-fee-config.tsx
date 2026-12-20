import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { t } from '@koovela/i18n';
import {
  approveFeeConfigVersion,
  listFeeConfigVersions,
  setFeeConfig,
  type FeeConfigVersion,
} from '@koovela/sdk/payments';
import { Alert, Button, EmptyState, Field, Skeleton } from '@koovela/ui-web';

/**
 * G26 · Taxas da Koovela — configuração versionada com dupla aprovação (Spec 012 T013/T071, REQ-PAG-044).
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0, frame G26 (160:3302).
 *
 * Os campos do formulário ficam vazios de propósito (sem padrão hardcoded): os valores em vigor vêm
 * exclusivamente da versão aprovada persistida. Quem propõe uma versão não pode aprová-la.
 */
export const meta = () => [{ title: t('admin.fee_config.page_title') }];

const dateFormatter = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

function formatCents(value: number | bigint): string {
  const v = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
  const abs = v < 0n ? -v : v;
  const reais = (abs / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${v < 0n ? '-' : ''}R$\u00a0${reais},${(abs % 100n).toString().padStart(2, '0')}`;
}

function formatDate(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? iso : dateFormatter.format(parsed);
}

function extractProblemMessage(data: unknown, fallback: string): string {
  const body = data as { code?: unknown; detail?: unknown } | undefined;
  if (body?.code === 'payments.dual_approval_same_actor') {
    return t('admin.fee_config.same_actor_error');
  }
  if (body?.code === 'payments.fee_config_already_approved') {
    return t('admin.fee_config.already_approved_error');
  }
  if (typeof body?.detail === 'string' && body.detail.trim().length > 0) {
    return body.detail;
  }
  return fallback;
}

function parseNonNegativeInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export default function PaymentsFeeConfigPage() {
  const [takeRateBps, setTakeRateBps] = useState('');
  const [bookingFeeCents, setBookingFeeCents] = useState('');
  const [idleFeeBps, setIdleFeeBps] = useState('');
  const [validFrom, setValidFrom] = useState('');

  const [active, setActive] = useState<FeeConfigVersion | null>(null);
  const [versions, setVersions] = useState<readonly FeeConfigVersion[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const loadVersions = useCallback(async () => {
    setLoading(true);
    const res = await listFeeConfigVersions().catch(() => undefined);
    setLoading(false);
    if (res?.status === 200) {
      setActive(res.data.active ?? null);
      setVersions(res.data.versions);
    } else {
      setError(extractProblemMessage(res?.data, t('admin.fee_config.load_error')));
    }
  }, []);

  useEffect(() => {
    void loadVersions();
  }, [loadVersions]);

  async function handlePublish(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    setNotice(undefined);

    const parsedTake = parseNonNegativeInt(takeRateBps);
    const parsedBooking = parseNonNegativeInt(bookingFeeCents);
    const parsedIdle = parseNonNegativeInt(idleFeeBps);
    const parsedDate = validFrom ? new Date(validFrom) : null;

    if (
      parsedTake === null ||
      parsedTake > 10_000 ||
      parsedBooking === null ||
      parsedIdle === null ||
      parsedIdle > 10_000 ||
      !parsedDate ||
      Number.isNaN(parsedDate.getTime())
    ) {
      setError(t('admin.fee_config.invalid_fields'));
      return;
    }

    setSubmitting(true);
    const res = await setFeeConfig({
      take_rate_bps: parsedTake,
      booking_fee_cents: parsedBooking,
      idle_fee_bps: parsedIdle,
      valid_from: parsedDate.toISOString(),
    }).catch(() => undefined);
    setSubmitting(false);

    if (res?.status === 200) {
      setTakeRateBps('');
      setBookingFeeCents('');
      setIdleFeeBps('');
      setValidFrom('');
      setNotice(t('admin.fee_config.published_ok'));
      await loadVersions();
    } else {
      setError(extractProblemMessage(res?.data, t('admin.fee_config.publish_error')));
    }
  }

  async function handleApprove(versionId: string) {
    setError(undefined);
    setNotice(undefined);
    setApprovingId(versionId);
    const res = await approveFeeConfigVersion(versionId, {}).catch(() => undefined);
    setApprovingId(null);

    if (res?.status === 200) {
      setNotice(t('admin.fee_config.approved_ok'));
      await loadVersions();
    } else {
      setError(extractProblemMessage(res?.data, t('admin.fee_config.approve_error')));
    }
  }

  return (
    <section className="kv-stack kv-form-page" data-screen-code="G26">
      <div>
        <h1>{t('admin.fee_config.title')}</h1>
        <p className="kv-muted">{t('admin.fee_config.note')}</p>
      </div>

      {error ? <Alert tone="error" title={error} /> : null}
      {notice ? <Alert tone="success" title={notice} /> : null}

      <form className="kv-panel kv-stack" onSubmit={handlePublish}>
        <h2>{t('admin.fee_config.new_version')}</h2>
        <div className="kv-form-fields">
          <Field
            label={t('admin.fee_config.take_rate_bps')}
            type="number"
            min={0}
            max={10000}
            required
            value={takeRateBps}
            onChange={(e) => setTakeRateBps(e.target.value)}
          />
          <Field
            label={t('admin.fee_config.booking_fee_cents')}
            type="number"
            min={0}
            required
            value={bookingFeeCents}
            onChange={(e) => setBookingFeeCents(e.target.value)}
          />
          <Field
            label={t('admin.fee_config.idle_fee_bps')}
            type="number"
            min={0}
            max={10000}
            required
            value={idleFeeBps}
            onChange={(e) => setIdleFeeBps(e.target.value)}
          />
          <Field
            label={t('admin.fee_config.valid_from')}
            type="datetime-local"
            required
            value={validFrom}
            onChange={(e) => setValidFrom(e.target.value)}
          />
        </div>
        <div className="kv-form-actions">
          <Button type="submit" disabled={submitting}>
            {t('admin.fee_config.publish_for_approval')}
          </Button>
        </div>
      </form>

      <div className="kv-stack">
        <h2>{t('admin.fee_config.versions')}</h2>

        {loading && !versions ? (
          <Skeleton shape="card" />
        ) : versions && versions.length === 0 ? (
          <EmptyState icon="percent" title={t('admin.fee_config.empty')} />
        ) : versions ? (
          <ul className="kv-stack" aria-label={t('admin.fee_config.versions')}>
            {versions.map((version) => {
              const isCurrent = active?.id === version.id;
              const isPending = version.status === 'pending_approval';
              const statusLabel = isCurrent
                ? t('admin.fee_config.active_badge')
                : isPending
                  ? t('admin.fee_config.pending_approval')
                  : t('admin.fee_config.approved_badge');

              return (
                <li key={version.id} className="kv-panel kv-stack">
                  <div className="kv-form-actions">
                    <strong>{t('admin.fee_config.active_since', { date: formatDate(version.valid_from) })}</strong>
                    <span className="kv-muted">{statusLabel}</span>
                  </div>

                  <dl className="kv-stat-grid">
                    <div className="kv-stat">
                      <dt>{t('admin.fee_config.take_rate_bps')}</dt>
                      <dd>{t('admin.fee_config.bps_value', { value: version.take_rate_bps })}</dd>
                    </div>
                    <div className="kv-stat">
                      <dt>{t('admin.fee_config.booking_fee_cents')}</dt>
                      <dd>{formatCents(version.booking_fee_cents)}</dd>
                    </div>
                    <div className="kv-stat">
                      <dt>{t('admin.fee_config.idle_fee_bps')}</dt>
                      <dd>{t('admin.fee_config.bps_value', { value: version.idle_fee_bps })}</dd>
                    </div>
                  </dl>

                  {isPending ? (
                    <div className="kv-form-actions">
                      <Button
                        type="button"
                        disabled={approvingId === version.id}
                        onClick={() => void handleApprove(version.id)}
                      >
                        {t('admin.fee_config.approve')}
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
