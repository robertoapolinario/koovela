import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { deactivateCareAlert, listCareAlerts, type CareAlertView } from '@koovela/sdk/care-notes';
import { Alert, Button } from '@koovela/ui-web';

function signature(alert: CareAlertView): string {
  const date = new Date(alert.created_at).toLocaleDateString('pt-BR');
  return alert.author_name ? t('care_alerts.created_by', { name: alert.author_name, date }) : t('care_alerts.created_on', { date });
}

export interface CareAlertBannerProps {
  readonly consumerId: string;
  readonly businessId?: string | undefined;
  /** Na agenda da Recepção (P03), exibe apenas o indicativo "Há alerta" sem renderizar texto. */
  readonly flagOnly?: boolean | undefined;
  /** Na ficha (P09), quem vê o texto também pode desativar. */
  readonly manage?: boolean | undefined;
  /** Na KD2 e na P09, mostra quem criou o alerta e quando. */
  readonly showDate?: boolean | undefined;
}

/**
 * Alerta de cuidado para KD2 (conteúdo visível a quem atende) e P03 (Recepção vê só o indicativo).
 * Spec 020 US3, T024.
 */
export function CareAlertBanner({ consumerId, businessId, flagOnly = false, manage = false, showDate = false }: CareAlertBannerProps) {
  const [hasAlert, setHasAlert] = useState(false);
  const [failed, setFailed] = useState(false);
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

  async function deactivate(alertId: string) {
    setFailed(false);
    const r = await deactivateCareAlert(alertId).catch(() => undefined);
    if (r?.status !== 200) return setFailed(true);
    const left = items.filter((i) => i.alert_id !== alertId);
    setItems(left);
    setHasAlert(left.length > 0);
  }

  if (!hasAlert) return null;

  return (
    <div className="kv-stack" data-testid="care-alert-banner">
      <Alert tone="warning" title={t('care_alerts.has_alert_badge')}>
        {flagOnly || items.length === 0 ? (
          <span data-testid="care-alert-hint">{t('care_alerts.has_alert_hint')}</span>
        ) : (
          items.map((alert) => (
            <div key={alert.alert_id} className="kv-row">
              <p data-testid="care-alert-text">{alert.body}</p>
              {showDate ? <span className="kv-muted">{signature(alert)}</span> : null}
              {manage ? (
                <Button type="button" variant="secondary" onClick={() => void deactivate(alert.alert_id)}>
                  {t('care_alerts.deactivate')}
                </Button>
              ) : null}
            </div>
          ))
        )}
      </Alert>
      {failed ? <Alert tone="error" title={t('care_alerts.error')} /> : null}
    </div>
  );
}
