import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { listCareAlerts, type CareAlertView } from '@koovela/sdk/care-notes';
import { Alert } from '@koovela/ui-web';

export interface CareAlertBannerProps {
  readonly consumerId: string;
  readonly businessId?: string | undefined;
  /** Na agenda da Recepção (P03), exibe apenas o indicativo "Há alerta" sem renderizar texto. */
  readonly flagOnly?: boolean | undefined;
}

/**
 * Alerta de cuidado para KD2 (conteúdo visível a quem atende) e P03 (Recepção vê só o indicativo).
 * Spec 020 US3, T024.
 */
export function CareAlertBanner({ consumerId, businessId, flagOnly = false }: CareAlertBannerProps) {
  const [hasAlert, setHasAlert] = useState(false);
  const [items, setItems] = useState<readonly CareAlertView[]>([]);

  useEffect(() => {
    if (!consumerId) return;
    let active = true;
    void listCareAlerts(consumerId, businessId ? { business_id: businessId } : undefined)
      .then((res) => {
        if (!active || res.status !== 200) return;
        setHasAlert(res.data.has_active_alert);
        setItems(flagOnly ? [] : res.data.items);
      })
      .catch(() => {
        if (!active) return;
        setHasAlert(false);
        setItems([]);
      });
    return () => {
      active = false;
    };
  }, [consumerId, businessId, flagOnly]);

  if (!hasAlert) return null;

  return (
    <div className="kv-stack" data-testid="care-alert-banner">
      <Alert tone="warning" title={t('care_alerts.has_alert_badge')}>
        {flagOnly || items.length === 0 ? (
          <span data-testid="care-alert-hint">{t('care_alerts.has_alert_hint')}</span>
        ) : (
          items.map((alert) => (
            <p key={alert.alert_id} data-testid="care-alert-text">
              {alert.body}
            </p>
          ))
        )}
      </Alert>
    </div>
  );
}
