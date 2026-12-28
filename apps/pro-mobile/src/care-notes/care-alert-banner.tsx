import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { listCareAlerts, type CareAlertView } from '@koovela/sdk/care-notes';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

const c = tokens.color;

export interface CareAlertBannerProps {
  readonly consumerId: string;
  readonly businessId?: string | undefined;
}

/**
 * Componente de alerta de cuidado para K02 (spec 020 US3, T024).
 * Profissional com agendamento vê o texto; se não houver permissão de conteúdo, vê só o indicativo.
 */
export function CareAlertBanner({ consumerId, businessId }: CareAlertBannerProps) {
  const [hasAlert, setHasAlert] = useState(false);
  const [items, setItems] = useState<readonly CareAlertView[]>([]);

  useEffect(() => {
    if (!consumerId) return;
    void listCareAlerts(consumerId, businessId ? { business_id: businessId } : undefined)
      .then((res) => {
        if (res.status === 200) {
          setHasAlert(res.data.has_active_alert);
          setItems(res.data.items);
        }
      })
      .catch(() => {
        setHasAlert(false);
        setItems([]);
      });
  }, [consumerId, businessId]);

  if (!hasAlert) return null;

  return (
    <View style={s.box} testID="care-alert-banner" accessibilityRole="alert">
      <Text style={s.badge}>{t('care_alerts.has_alert_badge')}</Text>
      {items.length > 0 ? (
        items.map((alert) => (
          <Text key={alert.alert_id} style={s.body} testID="care-alert-text">
            {alert.body}
          </Text>
        ))
      ) : (
        <Text style={s.hint} testID="care-alert-hint">
          {t('care_alerts.has_alert_hint')}
        </Text>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  box: {
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: c.feedback.warning.DEFAULT,
    backgroundColor: c.surface.subtle,
    gap: 4,
  },
  badge: { fontFamily: fontFamilyFor(700), fontSize: 13, color: c.text.primary },
  body: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary },
  hint: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
});
