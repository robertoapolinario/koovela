import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import { decideCareConsent, listMyCareConsents, type CareConsentItem } from '@koovela/sdk/care-notes';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Icon } from '@koovela/ui-native/icon';
import { Text } from '@koovela/ui-native/text';
import { Redirect, useRouter, type Href } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const c = tokens.color;

const fmtDate = (iso: string | null | undefined) =>
  iso ? new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso)) : '';

function stateLabel(item: CareConsentItem): { badge: string; sub: string; ok: boolean } {
  switch (item.state) {
    case 'granted':
      return {
        badge: t('care.consent.status_granted'),
        sub: item.requires_reconsent ? t('care.consent.reconsent_banner') : t('care.consent.state_granted_at', { date: fmtDate(item.granted_at) }),
        ok: !item.requires_reconsent,
      };
    case 'requested':
      return { badge: t('care.consent.status_requested'), sub: t('care.consent.state_waiting'), ok: false };
    case 'revoked':
      return { badge: t('care.consent.status_revoked'), sub: t('care.consent.state_revoked'), ok: false };
    case 'no_answer':
      return { badge: t('care.consent.status_no_answer'), sub: t('care.consent.state_no_answer'), ok: false };
    default:
      return { badge: t('care.consent.status_refused'), sub: t('care.consent.state_refused'), ok: false };
  }
}

/** C33 · Perfil › Anotações sobre mim (spec 020 US1, Figma 209:2421). */
export default function CareConsentsProfileMobile() {
  const careOn = useFlag('engagement.care_notes');
  if (!careOn) return <Redirect href="/profile" />;
  return <ManageScreen />;
}

function ManageScreen() {
  const router = useRouter();
  const [items, setItems] = useState<CareConsentItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<CareConsentItem | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await listMyCareConsents();
      if (r.status === 200) setItems(r.data.items);
      else setItems([]);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function decide(item: CareConsentItem, decision: 'grant' | 'revoke') {
    setBusyId(item.business_id);
    setNotice(null);
    setError(null);
    try {
      const r = await decideCareConsent(item.business_id, { decision, text_version: item.text_version, channel: 'app' });
      if (r.status === 200) {
        setNotice(decision === 'revoke' ? t('care.consent.revoked_body', { business: item.business_name }) : t('care.consent.granted_body', { business: item.business_name }));
        await load();
      } else {
        setError(t('care.consent.error'));
      }
    } catch {
      setError(t('care.consent.error'));
    } finally {
      setBusyId(null);
    }
  }

  if (confirming) {
    return (
      <RevokeConfirm
        item={confirming}
        onKeep={() => setConfirming(null)}
        onRevoke={() => {
          setConfirming(null);
          void decide(confirming, 'revoke');
        }}
      />
    );
  }

  return (
    <SafeAreaView style={s.page} testID="screen-C33">
      <ScrollView contentContainerStyle={s.content}>
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('nav.back')} onPress={() => router.back()} style={s.backBtn}>
            <Icon name="arrow-left" color={c.text.primary} size={20} />
          </Pressable>
          <Text accessibilityRole="header" style={s.navTitle}>
            {t('care.consent.manage_title')}
          </Text>
          <View style={s.spacer} />
        </View>

        <Text style={s.subtitle}>{t('care.consent.manage_subtitle')}</Text>
        {notice ? <Text accessibilityRole="text" style={s.notice}>{notice}</Text> : null}
        {error ? <Text accessibilityRole="alert" style={s.error}>{error}</Text> : null}

        {loading ? (
          <Text style={s.subtitle}>{t('care.consent.loading')}</Text>
        ) : items.length === 0 ? (
          <View style={s.card}>
            <Text style={s.subtitle}>{t('care.consent.manage_empty')}</Text>
          </View>
        ) : (
          items.map((item) => {
            const st = stateLabel(item);
            const busy = busyId === item.business_id;
            const active = item.state === 'granted' && !item.requires_reconsent;
            return (
              <View key={item.business_id} style={s.card} testID={`consent-card-${item.business_id}`}>
                <View style={s.rowTop}>
                  <View style={s.rowInfo}>
                    <Text style={s.bizName}>{item.business_name}</Text>
                    <Text style={s.rowSub}>{st.sub}</Text>
                  </View>
                  <View style={[s.badge, st.ok ? s.badgeOk : s.badgeWarn]}>
                    <Text style={st.ok ? s.badgeOkText : s.badgeWarnText}>{st.badge}</Text>
                  </View>
                </View>

                <View style={s.actions}>
                  {active ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${t('care.consent.view_notes')} ${item.business_name}`}
                      onPress={() => router.push(`/historico/anotacoes?business_id=${item.business_id}` as Href)}
                      style={s.secondaryBtn}
                      testID={`notes-${item.business_id}`}
                    >
                      <Text style={s.secondaryText}>{t('care.consent.view_notes')}</Text>
                    </Pressable>
                  ) : null}
                  {active ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${t('care.consent.revoke_action')} ${item.business_name}`}
                      disabled={busy}
                      onPress={() => setConfirming(item)}
                      style={s.ghostBtn}
                      testID={`revoke-${item.business_id}`}
                    >
                      <Text style={s.ghostText}>{t('care.consent.revoke_action')}</Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${t(item.state === 'requested' ? 'care.consent.respond_action' : 'care.consent.grant_action')} ${item.business_name}`}
                      disabled={busy}
                      onPress={() =>
                        item.state === 'requested'
                          ? router.push({ pathname: '/care-consent/[businessId]', params: { businessId: item.business_id } })
                          : void decide(item, 'grant')
                      }
                      style={s.secondaryBtn}
                      testID={`grant-${item.business_id}`}
                    >
                      <Text style={s.secondaryText}>{t(item.state === 'requested' ? 'care.consent.respond_action' : 'care.consent.grant_action')}</Text>
                    </Pressable>
                  )}
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

/** Confirmação antes de retirar a permissão (Figma 209:2505). */
function RevokeConfirm({ item, onKeep, onRevoke }: { readonly item: CareConsentItem; readonly onKeep: () => void; readonly onRevoke: () => void }) {
  const business = item.business_name;
  const points = [
    { icon: 'x', title: t('care.consent.revoke_confirm_new_title'), body: t('care.consent.revoke_confirm_new_body') },
    { icon: 'clock', title: t('care.consent.revoke_confirm_kept_title'), body: t('care.consent.revoke_confirm_kept_body') },
    { icon: 'message', title: t('care.consent.revoke_confirm_notified_title', { business }), body: t('care.consent.revoke_confirm_notified_body') },
  ] as const;
  return (
    <SafeAreaView style={s.page} testID="screen-C33-revoke">
      <ScrollView contentContainerStyle={s.content}>
        <View style={s.header}>
          <Pressable accessibilityRole="button" accessibilityLabel={t('nav.back')} onPress={onKeep} style={s.backBtn}>
            <Icon name="arrow-left" color={c.text.primary} size={20} />
          </Pressable>
          <Text style={s.navTitle}>{t('care.consent.manage_title')}</Text>
          <View style={s.spacer} />
        </View>
        <Text accessibilityRole="header" style={s.confirmTitle}>
          {t('care.consent.revoke_confirm_title', { business })}
        </Text>
        <View style={s.card}>
          {points.map((p) => (
            <View key={p.icon} style={s.point}>
              <Icon name={p.icon} color={c.text.brand} size={20} />
              <View style={s.rowInfo}>
                <Text style={s.bizName}>{p.title}</Text>
                <Text style={s.rowSub}>{p.body}</Text>
              </View>
            </View>
          ))}
        </View>
        <Pressable accessibilityRole="button" onPress={onRevoke} style={s.confirmBtn} testID={`revoke-confirm-${item.business_id}`}>
          <Text style={s.confirmText}>{t('care.consent.revoke_action')}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={onKeep} style={s.keepBtn} testID={`revoke-keep-${item.business_id}`}>
          <Text style={s.secondaryText}>{t('care.consent.revoke_keep')}</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  confirmTitle: { fontFamily: fontFamilyFor(600), fontSize: 24, lineHeight: 30, color: c.text.heading },
  point: { flexDirection: 'row', gap: 12 },
  confirmBtn: { height: 52, borderRadius: 999, backgroundColor: c.surface.brand, alignItems: 'center', justifyContent: 'center' },
  confirmText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text['on-brand'] },
  keepBtn: {
    height: 52,
    borderRadius: 999,
    backgroundColor: c.surface.card,
    borderWidth: 1,
    borderColor: c.border.strong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 14 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: c.surface.card,
    borderWidth: 1,
    borderColor: c.border.default,
    alignItems: 'center',
    justifyContent: 'center',
  },
  spacer: { width: 40 },
  navTitle: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  subtitle: { fontFamily: fontFamilyFor(400), fontSize: 15, lineHeight: 22, color: c.text.secondary },
  card: { backgroundColor: c.surface.card, borderWidth: 1, borderColor: c.border.default, borderRadius: 20, padding: 16, gap: 12 },
  rowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  rowInfo: { flex: 1, gap: 2 },
  bizName: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  rowSub: { fontFamily: fontFamilyFor(400), fontSize: 13, lineHeight: 19, color: c.text.secondary },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  badgeOk: { backgroundColor: c.feedback.success.bg },
  badgeOkText: { fontFamily: fontFamilyFor(500), fontSize: 12, color: c.feedback.success.fg },
  badgeWarn: { backgroundColor: c.feedback.warning.bg },
  badgeWarnText: { fontFamily: fontFamilyFor(500), fontSize: 12, color: c.feedback.warning.fg },
  actions: { flexDirection: 'row', gap: 8 },
  secondaryBtn: {
    height: 40,
    paddingHorizontal: 18,
    borderRadius: 999,
    backgroundColor: c.surface.card,
    borderWidth: 1,
    borderColor: c.border.strong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.heading },
  ghostBtn: { height: 40, paddingHorizontal: 18, borderRadius: 999, alignItems: 'center', justifyContent: 'center' },
  ghostText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.brand },
  notice: { fontFamily: fontFamilyFor(500), fontSize: 13, color: c.feedback.success.fg },
  error: { fontFamily: fontFamilyFor(500), fontSize: 13, color: c.feedback.error.fg },
});
