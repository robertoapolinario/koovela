import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import {
  cancelMyAppointment,
  getMyAppointment,
  rescheduleMyAppointment,
  type Appointment,
} from '@koovela/sdk/appointments';
import { policyNoticeKey } from '@koovela/sdk/appointment-policy';
import { getMyReview } from '@koovela/sdk/reviews';
import { getConsumerAvailability } from '@koovela/sdk/scheduling';
import { changeOccurrence, createSeriesFromAppointment, listMySeries, type Series, type SeriesInput } from '@koovela/sdk/series';
import { loadSeriesPackages, type SeriesPackage } from '@koovela/sdk/series-payment';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { AppointmentCareNotes } from '../../src/care-notes/note-card';
import { OfferOptinQuestion } from '../../src/waitlist/offer-optin';

const c = tokens.color;
const FREQUENCIES: readonly SeriesInput['frequency'][] = ['weekly', 'every_2_weeks', 'every_3_weeks', 'every_4_weeks', 'monthly_by_weekday_position'];
const SERIES_TAB = '/(tabs)/series';
const SCOPES = ['this', 'this_and_following', 'whole_series'] as const;
type Scope = (typeof SCOPES)[number];
const FEES_ACK_CODE = 'series.fees_ack_required';

const fmtDate = (iso: string) => new Date(iso).toLocaleString('pt-BR');

/**
 * C12 · Detalhe do agendamento + C13 ações de cancelamento no app do consumidor (Spec 009), com "Repetir"
 * (Spec 013, T016/T048; Figma 199:1925): o botão abre a frequência e, para quem tem pacote no
 * estabelecimento, a forma de pagamento. A série nasce com 10 vezes; o restante da regra (término, sinal)
 * fica na tela web W11 até o protótipo do C12 trazer os campos.
 */
export default function ConsumerMobileAppointmentDetail() {
  /** `confirmed`: a pessoa acabou de confirmar; só aí vem a pergunta sobre ofertas (spec 014, REQ-FIL-041). */
  const { id, confirmed } = useLocalSearchParams<{ id: string; confirmed?: string }>();
  const careNotesOn = useFlag('engagement.care_notes');
  const [appt, setAppt] = useState<Appointment | null>(null);
  const [repeat, setRepeat] = useState<SeriesInput['frequency'] | null>(null);
  const [repeatOpen, setRepeatOpen] = useState(false);
  const [packages, setPackages] = useState<readonly SeriesPackage[]>([]);
  /** Conta do pacote que paga as vezes; nulo paga no local. */
  const [packageId, setPackageId] = useState<string | null>(null);
  const [repeatError, setRepeatError] = useState<string | null>(null);
  const [seriesRef, setSeriesRef] = useState<{ seriesId: string; sequence: number } | null>(null);
  const [scope, setScope] = useState<Scope>('this');
  const [feesWarning, setFeesWarning] = useState<string | null>(null);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [rescheduleSlots, setRescheduleSlots] = useState<string[]>([]);
  const [rescheduleLoading, setRescheduleLoading] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);
  const [rescheduleBusy, setRescheduleBusy] = useState(false);

  /** Spec 016: atendimento concluído pode ser avaliado por iniciativa própria (REQ-AVA-005); a API responde 404 com a função desligada. */
  const [reviewLink, setReviewLink] = useState<'open' | 'open_existing' | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    const r = await getMyAppointment(String(id));
    if (r.status === 200) {
      setAppt(r.data);
      if (r.data.business?.slug) void loadSeriesPackages(r.data.business.slug, t('series.package_choice')).then((all) => setPackages(all.filter((p) => p.available > 0)));
    }
    if (r.status === 200 && r.data.state === 'CONCLUIDO') {
      const review = await getMyReview(String(id)).catch(() => null);
      if (review?.status === 200) setReviewLink(review.data.review ? 'open_existing' : review.data.can_review ? 'open' : null);
    }
    const sr = await listMySeries().catch(() => null);
    const items = ((sr?.status === 200 ? sr.data : null) as { items?: Series[] } | null)?.items ?? [];
    let ref: { seriesId: string; sequence: number } | null = null;
    for (const it of items) {
      const o = it.occurrences.find((x) => x.appointment_id === String(id));
      if (o?.sequence) ref = { seriesId: it.series_id, sequence: o.sequence };
    }
    setSeriesRef(ref);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function loadRescheduleSlots(target: Appointment) {
    const slug = target.business?.slug;
    if (!slug || !target.branch_id || !target.item_id) {
      setRescheduleSlots([]);
      return;
    }
    setRescheduleLoading(true);
    try {
      const from = new Date().toISOString().slice(0, 10);
      const r = await getConsumerAvailability(slug, {
        branch_id: target.branch_id,
        item_kind: target.item_kind === 'combo' ? 'combo' : 'service',
        item_id: target.item_id,
        from,
        days: 7,
      });
      if (r.status === 200) {
        const d = r.data as unknown as { days?: { starts: { start: string }[] }[] };
        const flat = (d.days ?? []).flatMap((day) => (day.starts ?? []).map((x) => x.start));
        setRescheduleSlots(flat);
      } else {
        setRescheduleSlots([]);
      }
    } catch {
      setRescheduleSlots([]);
    } finally {
      setRescheduleLoading(false);
    }
  }

  function openReschedule() {
    if (!appt) return;
    setRescheduleError(null);
    setSelectedSlot(null);
    setRescheduleOpen(true);
    void loadRescheduleSlots(appt);
  }

  async function doReschedule() {
    if (!appt || !selectedSlot) return;
    setRescheduleBusy(true);
    setRescheduleError(null);
    try {
      if (seriesRef) {
        const r = await changeOccurrence(
          seriesRef.seriesId,
          seriesRef.sequence,
          'reschedule',
          { scope, start: selectedSlot },
          { headers: { 'Idempotency-Key': `${appt.appointment_id}-reschedule-${scope}-${selectedSlot}` } },
        );
        if (r.status === 200) {
          setRescheduleOpen(false);
          router.push(SERIES_TAB);
          return;
        }
        const problem = r.data as unknown as { detail?: string } | undefined;
        setRescheduleError(problem?.detail ?? t('series.scope'));
        return;
      }
      const r = await rescheduleMyAppointment(
        appt.appointment_id,
        { start: selectedSlot },
        { headers: { 'Idempotency-Key': `${appt.appointment_id}-reschedule-${selectedSlot}-${Date.now()}` } },
      );
      if (r.status === 200) {
        setRescheduleOpen(false);
        setSelectedSlot(null);
        setAppt(r.data);
        if (r.data.appointment_id !== appt.appointment_id) {
          router.replace(`/appointments/${r.data.appointment_id}`);
        }
      } else {
        const problem = r.data as unknown as { detail?: string } | undefined;
        setRescheduleError(
          problem?.detail ??
            (r.status === 409 ? 'Este horário acabou de ser ocupado. Escolha outro.' : 'Falha ao remarcar.'),
        );
        setSelectedSlot(null);
        void loadRescheduleSlots(appt);
      }
    } finally {
      setRescheduleBusy(false);
    }
  }

  async function doCancel() {
    if (!appt) return;
    if (seriesRef) {
      const r = await changeOccurrence(
        seriesRef.seriesId,
        seriesRef.sequence,
        'cancel',
        { scope, fees_ack: feesWarning !== null },
        { headers: { 'Idempotency-Key': `${appt.appointment_id}-${scope}-${feesWarning !== null}` } },
      );
      const problem = r.data as unknown as { code?: string; detail?: string } | undefined;
      if (r.status === 200) router.push(SERIES_TAB);
      else if (problem?.code === FEES_ACK_CODE) setFeesWarning(problem.detail ?? '');
      return;
    }
    const r = await cancelMyAppointment(
      appt.appointment_id,
      { reason: 'Cancelado pelo aplicativo' },
      { headers: { 'Idempotency-Key': String(Date.now()) } },
    );
    if (r.status === 200) setAppt(r.data);
  }

  async function doRepeat() {
    if (!appt || !repeat) return;
    setRepeatError(null);
    const r = await createSeriesFromAppointment(
      appt.appointment_id,
      { frequency: repeat, ends: 'after_n', after_n: 10, ...(packageId ? { payment_mode: 'package', package_account_id: packageId } : { payment_mode: 'on_site' }) },
      { headers: { 'Idempotency-Key': `${appt.appointment_id}-${repeat}-${packageId ?? 'on_site'}` } },
    );
    if (r.status === 201) router.push(SERIES_TAB);
    else setRepeatError((r.data as unknown as { detail?: string } | undefined)?.detail ?? t('series.repeat_title'));
  }

  const policyNotice = appt ? policyNoticeKey(appt) : null;

  if (!appt) {
    return (
      <SafeAreaView style={s.page} testID="screen-C12-loading">
        <Text style={s.muted}>{t('appointments.loading')}</Text>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={s.page} testID="screen-C12">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {appt.service_name}
        </Text>
        <Text style={s.rowText}>
          {appt.business?.name} · {appt.branch?.name}
        </Text>
        <Text style={s.muted}>
          {fmtDate(appt.start_at)} · {appt.professional.display_name} · {appt.state}
        </Text>
        {careNotesOn && appt.state === 'CONCLUIDO' ? <AppointmentCareNotes appointmentId={appt.appointment_id} businessId={appt.business_id} /> : null}
        {appt.branch?.address_full ? (
          <Text style={s.rowText} testID="c12-address">
            {t('appointments.address_value', { address: appt.branch.address_full })}
          </Text>
        ) : null}
        {appt.policy_consequences?.text ? (
          <Text style={s.muted} testID="c13-policy-text">
            {appt.policy_consequences.text}
          </Text>
        ) : null}
        {policyNotice ? (
          <Text style={s.rowText} testID="c13-policy-notice">
            {t(policyNotice)}
          </Text>
        ) : null}
        {reviewLink ? (
          <Pressable accessibilityRole="button" style={s.primaryBtn} onPress={() => router.push(`/review/${appt.appointment_id}`)} testID="c12-review">
            <Text style={s.primaryText}>{t(`review.${reviewLink}`)}</Text>
          </Pressable>
        ) : null}
        {appt.state === 'CONFIRMADO' && !repeatOpen ? (
          <Pressable accessibilityRole="button" style={s.repeatBtn} onPress={() => setRepeatOpen(true)} testID="c12-repeat-open">
            <Text style={s.repeatText}>{t('series.repeat_title')}</Text>
          </Pressable>
        ) : null}
        {appt.state === 'CONFIRMADO' && repeatOpen ? (
          <View style={s.actions} testID="c12-repeat">
            <Text accessibilityRole="header" style={s.rowText}>
              {t('series.repeat_title')}
            </Text>
            {FREQUENCIES.map((f) => (
              <Pressable
                key={f}
                accessibilityRole="radio"
                accessibilityState={{ selected: repeat === f }}
                style={[s.option, repeat === f ? s.optionOn : null]}
                onPress={() => setRepeat(f)}
              >
                <Text style={s.rowText}>{t(`series.frequency_${f}`)}</Text>
              </Pressable>
            ))}
            {packages.length > 0 ? (
              <View accessibilityRole="radiogroup" accessibilityLabel={t('series.payment')} style={s.actions} testID="c12-repeat-payment">
                <Text style={s.rowText}>{t('series.payment')}</Text>
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ selected: packageId === null }}
                  style={[s.option, packageId === null ? s.optionOn : null]}
                  onPress={() => setPackageId(null)}
                >
                  <Text style={s.rowText}>{t('series.payment_on_site')}</Text>
                </Pressable>
                {packages.map((p) => (
                  <Pressable
                    key={p.account_id}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: packageId === p.account_id }}
                    style={[s.option, packageId === p.account_id ? s.optionOn : null]}
                    onPress={() => setPackageId(p.account_id)}
                  >
                    <Text style={s.rowText}>{t('series.package_option', { name: p.name, n: p.available })}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {repeatError ? (
              <Text accessibilityRole="alert" style={s.cancelText}>
                {repeatError}
              </Text>
            ) : null}
            <Pressable style={s.primaryBtn} disabled={!repeat} onPress={() => void doRepeat()} testID="c12-repeat-confirm">
              <Text style={s.primaryText}>{t('series.confirm_repeat')}</Text>
            </Pressable>
          </View>
        ) : null}
        {confirmed === '1' && appt.business_id ? <OfferOptinQuestion businessId={appt.business_id} /> : null}
        {appt.allowed_actions.includes('reschedule') && !rescheduleOpen ? (
          <Pressable
            accessibilityRole="button"
            style={s.repeatBtn}
            onPress={openReschedule}
            testID="c13-reschedule-open"
          >
            <Text style={s.repeatText}>{t('appointments.reschedule')}</Text>
          </Pressable>
        ) : null}
        {appt.allowed_actions.includes('reschedule') && rescheduleOpen ? (
          <View style={s.actions} testID="c13-reschedule-panel">
            <Text accessibilityRole="header" style={s.rowText}>
              {t('appointments.reschedule_title')}
            </Text>
            {seriesRef ? (
              <View accessibilityRole="radiogroup" accessibilityLabel={t('series.scope')} style={s.actions} testID="c13-reschedule-scope">
                {SCOPES.map((v) => (
                  <Pressable
                    key={v}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: scope === v }}
                    style={[s.option, scope === v ? s.optionOn : null]}
                    onPress={() => setScope(v)}
                  >
                    <Text style={s.rowText}>{t(`series.scope_${v}`)}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            <Text style={s.muted}>{t('appointments.available_slots')}</Text>
            {rescheduleLoading ? (
              <Text style={s.muted}>{t('appointments.loading')}</Text>
            ) : rescheduleSlots.length === 0 ? (
              <Text style={s.muted} testID="c13-reschedule-empty">
                {t('appointments.no_slots_date')}
              </Text>
            ) : (
              rescheduleSlots.map((slotIso) => (
                <Pressable
                  key={slotIso}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: selectedSlot === slotIso }}
                  style={[s.option, selectedSlot === slotIso ? s.optionOn : null]}
                  onPress={() => setSelectedSlot(slotIso)}
                  testID="c13-reschedule-slot"
                >
                  <Text style={s.rowText}>{fmtDate(slotIso)}</Text>
                </Pressable>
              ))
            )}
            {rescheduleError ? (
              <Text accessibilityRole="alert" style={s.cancelText} testID="c13-reschedule-error">
                {rescheduleError}
              </Text>
            ) : null}
            <Pressable
              accessibilityRole="button"
              style={s.primaryBtn}
              disabled={!selectedSlot || rescheduleBusy}
              onPress={() => void doReschedule()}
              testID="c13-reschedule-confirm"
            >
              <Text style={s.primaryText}>{t('appointments.confirm_reschedule')}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              style={s.repeatBtn}
              disabled={rescheduleBusy}
              onPress={() => setRescheduleOpen(false)}
              testID="c13-reschedule-close"
            >
              <Text style={s.repeatText}>{t('appointments.back')}</Text>
            </Pressable>
          </View>
        ) : null}
        {appt.allowed_actions.includes('cancel') ? (
          <View style={s.actions}>
            {seriesRef ? (
              <View accessibilityRole="radiogroup" accessibilityLabel={t('series.scope')} style={s.actions} testID="c13-scope">
                {SCOPES.map((v) => (
                  <Pressable
                    key={v}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: scope === v }}
                    style={[s.option, scope === v ? s.optionOn : null]}
                    onPress={() => setScope(v)}
                  >
                    <Text style={s.rowText}>{t(`series.scope_${v}`)}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {feesWarning !== null ? (
              <Text accessibilityRole="alert" style={s.cancelText} testID="c13-fees">
                {feesWarning} {t('series.fees_ack')}
              </Text>
            ) : null}
            <Pressable style={s.cancelBtn} onPress={() => void doCancel()} testID="c13-cancel-btn">
              <Text style={s.cancelText}>{t('appointments.cancel_appointment')}</Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  rowText: { fontFamily: fontFamilyFor(400), fontSize: 15, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  actions: { marginTop: 12, gap: 8 },
  cancelBtn: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.feedback.error.DEFAULT, alignItems: 'center' },
  cancelText: { color: c.feedback.error.DEFAULT, fontFamily: fontFamilyFor(600) },
  option: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.default },
  optionOn: { borderColor: c.border.brand },
  repeatBtn: { minHeight: 44, padding: 12, borderRadius: 999, borderWidth: 1, borderColor: c.border.input, alignItems: 'center', justifyContent: 'center' },
  repeatText: { color: c.text.heading, fontFamily: fontFamilyFor(600) },
  primaryBtn: { padding: 12, borderRadius: 8, backgroundColor: c.surface.brand, alignItems: 'center' },
  primaryText: { color: c.text['on-brand'], fontFamily: fontFamilyFor(600) },
});
