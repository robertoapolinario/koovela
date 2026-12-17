import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { evaluateFlagsForClient } from '@koovela/sdk/backoffice';
import { getActiveSupportSession } from '@koovela/sdk/identity';
import { Alert, EmptyState, Skeleton } from '@koovela/ui-web';
import { RefundAction } from '../components/payments/RefundAction.tsx';

/**
 * P21 · Financeiro: recebimentos e split (Figma 14:2693; spec 012 US6, T046).
 * Libera o estorno manual atrás da flag `payments.enabled` e bloqueia em sessão de suporte;
 * o extrato completo, taxas e exportação chegam na US7 (T052).
 */
export const meta = () => [{ title: `${t('tenant.finance.title')} · Koovela` }];

export default function FinancePage() {
  const [paymentsEnabled, setPaymentsEnabled] = useState(false);
  const [flagsLoaded, setFlagsLoaded] = useState(false);
  const [isSupportSession, setIsSupportSession] = useState(false);

  useEffect(() => {
    let active = true;
    void evaluateFlagsForClient()
      .then((res) => {
        if (!active) return;
        if (res.status === 200 && res.data?.flags) {
          setPaymentsEnabled(Boolean(res.data.flags['payments.enabled']));
        }
      })
      .catch(() => {
        // Mantém valor seguro (false) em caso de falha na avaliação das flags.
      })
      .finally(() => {
        if (active) setFlagsLoaded(true);
      });

    void getActiveSupportSession()
      .then((res) => {
        if (!active) return;
        setIsSupportSession(res.status === 200 && res.data.session !== null);
      })
      .catch(() => {
        if (active) setIsSupportSession(false);
      });

    return () => {
      active = false;
    };
  }, []);

  return (
    <section className="kv-stack" data-screen-code="P21">
      <div>
        <h1>{t('tenant.finance.title')}</h1>
        <p className="kv-muted">{t('tenant.finance.subtitle')}</p>
      </div>

      {!flagsLoaded ? (
        <Skeleton shape="card" />
      ) : !paymentsEnabled ? (
        <Alert tone="warning" title={t('payments.refund.feature_disabled')} />
      ) : (
        <section className="kv-panel kv-stack" aria-labelledby="refund-section-title">
          <h2 id="refund-section-title">{t('tenant.finance.refund_section')}</h2>
          <RefundAction isSupportSession={isSupportSession} />
        </section>
      )}

      <EmptyState icon="wallet" title={t('tenant.finance.us7_pending_title')}>
        <p>{t('tenant.finance.us7_pending_desc')}</p>
      </EmptyState>
    </section>
  );
}
