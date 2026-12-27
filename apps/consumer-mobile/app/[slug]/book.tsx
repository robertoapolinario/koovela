import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import {
  confirmMyAppointment,
  createDraftAppointment,
  getMyAppointment,
  type Appointment,
} from '@koovela/sdk/appointments';
import { listMyBalances } from '@koovela/sdk/payments';
import { getConsumerAvailability } from '@koovela/sdk/scheduling';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Icon } from '@koovela/ui-native/icon';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;
const fmtDate = (iso: string) => new Date(iso).toLocaleString('pt-BR');
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

/**
 * C07 (Escolha de profissional e horário) + C08 (Resumo, hold 10 min, nota e confirmação) no consumer-mobile.
 * Com saldo no estabelecimento, oferece usar uma sessão do pacote no lugar do pagamento (spec 012 US8, T057).
 */
export default function ConsumerMobileBookScreen() {
  const { slug, branch_id, item_kind, item_id, appointment_id } = useLocalSearchParams<{
    /** Vaga aceita na fila de espera (spec 014): o horário já está seguro, falta revisar e confirmar. */
    appointment_id?: string;
    slug: string;
    branch_id: string;
    item_kind?: string;
    item_id: string;
  }>();
  const [dateIso] = useState(() => new Date().toISOString().slice(0, 10));
  const [slots, setSlots] = useState<string[]>([]);
  const [draft, setDraft] = useState<Appointment | null>(null);
  const [note, setNote] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [balances, setBalances] = useState<readonly { account_id: string; available: number }[]>([]);
  const [balanceAccountId, setBalanceAccountId] = useState('');
  const waitlistOn = useFlag('scheduling.waitlist');

  useEffect(() => {
    if (!appointment_id) return;
    void getMyAppointment(appointment_id)
      .then((r) => {
        if (r.status === 200 && r.data.state === 'RASCUNHO') setDraft(r.data);
        else if (r.status === 200 && r.data.state === 'PENDENTE_PAGAMENTO') router.replace(`/booking/payment?appointment_id=${encodeURIComponent(appointment_id)}&slug=${encodeURIComponent(String(slug ?? ''))}`);
        else if (r.status === 200 && r.data.state === 'CONFIRMADO') router.replace(`/appointments/${appointment_id}`);
        else setErr(t('waitlist.offer_hold_gone'));
      })
      .catch(() => setErr(t('waitlist.offer_hold_gone')));
  }, [appointment_id, slug]);

  useEffect(() => {
    if (!slug) return;
    void listMyBalances(String(slug))
      .then((r) => {
        if (r.status !== 200 || !Array.isArray(r.data?.items)) return;
        setBalances((r.data.items as { account_id: string; available: number }[]).filter((b) => b.available > 0));
      })
      .catch(() => undefined);
  }, [slug]);

  useEffect(() => {
    if (!slug || !branch_id || !item_id) return;
    void getConsumerAvailability(String(slug), {
      branch_id: String(branch_id),
      item_kind: item_kind === 'combo' ? 'combo' : 'service',
      item_id: String(item_id),
      from: dateIso,
      days: 1,
    })
      .then((r) => {
        if (r.status === 200) {
          const d = r.data as unknown as { days?: { starts: { start: string }[] }[] };
          setSlots((d.days?.[0]?.starts ?? []).map((x) => x.start));
        }
      })
      .catch(() => setSlots([]));
  }, [slug, branch_id, item_kind, item_id, dateIso]);

  async function pickSlot(startIso: string) {
    setErr(null);
    const r = await createDraftAppointment(
      String(slug),
      {
        branch_id: String(branch_id),
        item_kind: item_kind === 'combo' ? 'combo' : 'service',
        item_id: String(item_id),
        start: startIso,
        src: 'direct',
        channel: 'consumer_app',
        ...(balanceAccountId ? { balance_account_id: balanceAccountId } : {}),
      },
      { headers: { 'Idempotency-Key': String(Date.now()) } },
    );
    if (r.status === 201) setDraft(r.data);
    else setErr('Não foi possível reservar este horário.');
  }

  async function confirm() {
    if (!draft) return;
    setErr(null);
    const r = await confirmMyAppointment(
      draft.appointment_id,
      {
        note: note.trim() || null,
        policy_version_ack: draft.frozen?.policy_version_id ?? null,
      },
      { headers: { 'Idempotency-Key': String(Date.now()) } },
    );
    if (r.status === 200) {
      if (r.data.state === 'PENDENTE_PAGAMENTO') {
        router.replace(`/booking/payment?appointment_id=${encodeURIComponent(r.data.appointment_id)}&slug=${encodeURIComponent(String(slug ?? ''))}`);
        return;
      }
      router.replace(`/appointments/${r.data.appointment_id}?confirmed=1`);
    } else {
      setErr('Não foi possível confirmar.');
    }
  }

  return (
    <SafeAreaView style={s.page} testID={draft ? 'screen-C08' : 'screen-C07'}>
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {draft ? t('appointments.confirm_booking') : t('appointments.choose_slot')}
        </Text>
        {err ? <Text style={s.error}>{err}</Text> : null}

        {draft ? (
          <View style={s.card}>
            <Text style={s.rowText}>{draft.service_name}</Text>
            <Text style={s.muted}>{draft.professional.display_name}</Text>
            <Text style={s.muted}>{fmtDate(draft.start_at)}</Text>
            {draft.payment_source?.kind === 'balance' ? (
              <Text style={s.muted} testID="c08-package-session">{t('payments.balance_paid_with_session')}</Text>
            ) : null}
            {draft.policy_consequences?.text ? (
              <Text style={s.muted} testID="c08-policy-text">{draft.policy_consequences.text}</Text>
            ) : null}
            <TextInput
              style={s.input}
              placeholder={t('appointments.note_placeholder')}
              maxLength={300}
              value={note}
              onChangeText={setNote}
              testID="c08-note-input"
            />
            <Pressable style={s.primaryBtn} onPress={() => void confirm()} testID="c08-confirm-btn">
              <Text style={s.primaryBtnText}>{t('appointments.confirm_booking')}</Text>
            </Pressable>
          </View>
        ) : (
          <>
          {balances.length > 0 ? (
            <View style={s.card} testID="c07-balance-source">
              <Text style={s.rowText}>{t('payments.balance_source_label')}</Text>
              {[{ account_id: '', label: t('payments.balance_pay_normally') }, ...balances.map((b) => ({ account_id: b.account_id, label: t('payments.balance_use_option', { available: b.available }) }))].map((o) => (
                <Pressable
                  key={o.account_id || 'pay'}
                  style={[s.slotBtn, balanceAccountId === o.account_id ? s.selected : null]}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: balanceAccountId === o.account_id }}
                  onPress={() => setBalanceAccountId(o.account_id)}
                  testID={o.account_id ? 'c07-use-package' : 'c07-pay-normally'}
                >
                  <Text style={s.rowText}>{o.label}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          <View style={s.slots}>
            {slots.length === 0 ? (
              <Text style={s.muted}>{t('appointments.no_slots_today')}</Text>
            ) : (
              slots.map((st) => (
                <Pressable key={st} style={s.slotBtn} onPress={() => void pickSlot(st)} testID="c07-slot">
                  <Text style={s.rowText}>{fmtTime(st)}</Text>
                </Pressable>
              ))
            )}
          </View>
          {waitlistOn ? (
            <Pressable
              style={[s.card, s.waitlist]}
              accessibilityRole="button"
              accessibilityLabel={`${t('waitlist.card_title')} ${t('waitlist.card_body')}`}
              onPress={() => router.push({ pathname: '/waitlist', params: { slug: String(slug), branch_id: String(branch_id), item_kind: item_kind === 'combo' ? 'combo' : 'service', item_id: String(item_id) } })}
              testID="c07-waitlist"
            >
              <Icon name="bell" size={20} color={c.text.brand} />
              <View style={s.waitlistText}>
                <Text style={s.rowText}>{t('waitlist.card_title')}</Text>
                <Text style={s.muted}>{t('waitlist.card_body')}</Text>
              </View>
              <Icon name="chevron-right" size={20} color={c.text.secondary} />
            </Pressable>
          ) : null}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  card: { padding: 14, borderRadius: 10, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, gap: 10 },
  waitlist: { flexDirection: 'row', alignItems: 'center' },
  waitlistText: { flex: 1 },
  slots: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  slotBtn: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card },
  selected: { borderColor: c.surface.brand, borderWidth: 2 },
  primaryBtn: { padding: 14, borderRadius: 8, backgroundColor: c.surface.brand, alignItems: 'center' },
  primaryBtnText: { color: c.surface.card, fontFamily: fontFamilyFor(600) },
  rowText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  error: { fontFamily: fontFamilyFor(400), color: c.feedback.error.DEFAULT, fontSize: 13 },
  input: { borderWidth: 1, borderColor: c.border.default, borderRadius: 8, padding: 10, color: c.text.primary },
});
