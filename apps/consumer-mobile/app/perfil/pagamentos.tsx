import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import {
  listSavedCards,
  removeSavedCard,
  revokeRecurringCardConsent,
  type SavedCard,
} from '@koovela/sdk/payments';
import { LinkButton } from '@koovela/ui-native';
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;

/**
 * C10 · Meio de pagamento / cartões salvos (Spec 012, REQ-PAG-024, T032):
 * lista cartões salvos com bandeira, últimos 4 dígitos, aviso de cartão vencido,
 * consentimentos registrados e ação de remoção.
 */
export default function ConsumerSavedCardsMobile() {
  const [cards, setCards] = useState<SavedCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await listSavedCards();
      if (r.status === 200 && Array.isArray(r.data?.cards)) {
        setCards(r.data.cards);
      } else {
        setCards([]);
      }
    } catch {
      setCards([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleRemove(cardId: string) {
    setRemovingId(cardId);
    setNotice(null);
    setError(null);
    try {
      const r = await removeSavedCard(cardId);
      if (r.status === 204) {
        setCards((prev) => prev.filter((card) => card.card_id !== cardId));
        setNotice(t('payments.saved_cards_removed'));
      }
    } finally {
      setRemovingId(null);
    }
  }

  async function handleRevokeRecurring(cardId: string) {
    setRevokingId(cardId);
    setNotice(null);
    setError(null);
    try {
      const r = await revokeRecurringCardConsent(cardId);
      if (r.status === 200) {
        setCards((prev) =>
          prev.map((card) =>
            card.card_id === cardId ? { ...card, consent_recurring_at: null } : card,
          ),
        );
        setNotice(t('payments.consent_recurring_revoked'));
      } else {
        setError(t('payments.saved_cards_revoke_recurring_error'));
      }
    } catch {
      setError(t('payments.saved_cards_revoke_recurring_error'));
    } finally {
      setRevokingId(null);
    }
  }

  return (
    <SafeAreaView style={s.page} testID="screen-C10">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('payments.saved_cards_title')}
        </Text>
        <Text style={s.small}>{t('payments.saved_cards_subtitle')}</Text>
        {notice ? (
          <Text style={s.small} testID="c10-notice">
            {notice}
          </Text>
        ) : null}
        {error ? (
          <Text style={s.error} testID="c10-error">
            {error}
          </Text>
        ) : null}

        {!loading && cards.length === 0 ? (
          <Text style={s.small} testID="c10-empty">
            {t('payments.saved_cards_empty')}
          </Text>
        ) : (
          <View style={s.card}>
            {cards.map((card) => {
              const expMonth = String(card.exp_month).padStart(2, '0');
              return (
                <View key={card.card_id} style={s.row} testID="c10-card-item">
                  <View style={s.flex}>
                    <Text style={s.rowText}>
                      {t('payments.card_saved_item', {
                        brand: card.brand,
                        last4: card.last4,
                        expMonth,
                        expYear: String(card.exp_year),
                      })}
                    </Text>
                    {card.is_expired ? (
                      <Text style={s.error} testID="c10-card-expired-badge">
                        {t('payments.card_expired_badge')}
                      </Text>
                    ) : null}
                    {card.consent_purchase_at ? (
                      <Text style={s.small}>{t('payments.saved_cards_consent_purchase')}</Text>
                    ) : null}
                    {card.consent_fee_at ? (
                      <Text style={s.small}>{t('payments.saved_cards_consent_fee')}</Text>
                    ) : null}
                    {card.consent_recurring_at ? (
                      <Text style={s.small}>{t('payments.saved_cards_consent_recurring')}</Text>
                    ) : null}
                  </View>
                  <View style={s.actions}>
                    {card.consent_recurring_at ? (
                      <LinkButton
                        label={
                          revokingId === card.card_id
                            ? t('payments.saved_cards_revoking_recurring')
                            : t('payments.saved_cards_revoke_recurring_btn')
                        }
                        onPress={() => void handleRevokeRecurring(card.card_id)}
                        testID={`c10-revoke-recurring-${card.card_id}`}
                      />
                    ) : null}
                    <LinkButton
                      label={
                        removingId === card.card_id
                          ? t('payments.saved_cards_removing')
                          : t('payments.saved_cards_remove_btn')
                      }
                      onPress={() => void handleRemove(card.card_id)}
                      testID={`c10-remove-${card.card_id}`}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { paddingHorizontal: 20, paddingTop: 8, paddingBottom: 24, gap: 14 },
  title: { fontFamily: fontFamilyFor(600), fontSize: 24, lineHeight: 29, color: c.text.primary },
  small: { fontFamily: fontFamilyFor(400), fontSize: 13, lineHeight: 19, color: c.text.secondary },
  error: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.feedback.error.DEFAULT },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 18, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  flex: { flex: 1, gap: 4 },
  actions: { alignItems: 'flex-end', gap: 4 },
  rowText: { fontFamily: fontFamilyFor(400), fontSize: 15, lineHeight: 22, color: c.text.primary },
});
