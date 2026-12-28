import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { deactivateCareAlert, listCareAlerts, type CareAlertView } from '@koovela/sdk/care-notes';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

const c = tokens.color;

function signature(alert: CareAlertView): string {
  const date = new Date(alert.created_at).toLocaleDateString('pt-BR');
  return alert.author_name ? t('care_alerts.created_by', { name: alert.author_name, date }) : t('care_alerts.created_on', { date });
}

export interface CareAlertBannerProps {
  readonly consumerId: string;
  readonly businessId?: string | undefined;
  /** No atendimento (Figma 212:1191), autor e Proprietário podem desativar (REQ-ANO-022); o servidor recusa os demais. */
  readonly manage?: boolean | undefined;
}

/**
 * Componente de alerta de cuidado para K02 (spec 020 US3, T024).
 * Profissional com agendamento vê o texto; se não houver permissão de conteúdo, vê só o indicativo.
 */
export function CareAlertBanner({ consumerId, businessId, manage = false }: CareAlertBannerProps) {
  const [hasAlert, setHasAlert] = useState(false);
  const [failed, setFailed] = useState(false);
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
    <View style={s.box} testID="care-alert-banner" accessibilityRole="alert">
      <Text style={s.badge}>{t('care_alerts.has_alert_badge')}</Text>
      {items.length > 0 ? (
        items.map((alert) => (
          <View key={alert.alert_id} style={s.item}>
            <Text style={s.body} testID="care-alert-text">
              {alert.body}
            </Text>
            <Text style={s.hint}>{signature(alert)}</Text>
            {manage ? (
              <Pressable accessibilityRole="button" onPress={() => void deactivate(alert.alert_id)} style={s.btn} testID="care-alert-deactivate">
                <Text style={s.body}>{t('care_alerts.deactivate')}</Text>
              </Pressable>
            ) : null}
          </View>
        ))
      ) : (
        <Text style={s.hint} testID="care-alert-hint">
          {t('care_alerts.has_alert_hint')}
        </Text>
      )}
      {failed ? <Text style={s.hint}>{t('care_alerts.error')}</Text> : null}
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
  item: { gap: 4 },
  btn: { minHeight: 44, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: c.border.input, alignItems: 'center', justifyContent: 'center' },
  body: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary },
  hint: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
});
