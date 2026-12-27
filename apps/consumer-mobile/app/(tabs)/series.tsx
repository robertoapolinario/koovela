import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { changeOccurrence, listMySeries, seriesCommand, type Series } from '@koovela/sdk/series';
import {
  authorizeCardForRecurring,
  loadSeriesCard,
  loadSeriesCards,
  loadSeriesPackages,
  seriesProgress,
  type SeriesCard,
  type SeriesPackage,
  type SeriesPaymentChoice,
} from '@koovela/sdk/series-payment';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const c = tokens.color;

type SeriesItem = Series & { readonly local_time?: string };

const fmt = (iso: string) => new Date(iso).toLocaleString('pt-BR');
const FEES_ACK_CODE = 'series.fees_ack_required';
/** Corpo sem chaves indefinidas (`exactOptionalPropertyTypes`). */
type CommandBody = { until?: string | undefined; fees_ack?: boolean | undefined; without_fees?: boolean | undefined };
const clean = (b: CommandBody) => ({
  ...(b.until ? { until: b.until } : {}),
  ...(b.fees_ack !== undefined ? { fees_ack: b.fees_ack } : {}),
  ...(b.without_fees ? { without_fees: true } : {}),
});
/** Aviso de multa do comando recusado: confirmar a pausa nunca encerra a série, e o contrário também não. */
type FeesWarning = { readonly seriesId: string; readonly cmd: 'pause' | 'end'; readonly until: string | undefined; readonly detail: string };
type PriceNotice = { readonly new_terms_from: string; readonly can_end_without_fees: boolean } | null | undefined;
const noticeOf = (it: SeriesItem): PriceNotice => (it as { price_notice?: PriceNotice }).price_notice;
const PAUSED_STATES: readonly string[] = ['paused', 'paused_for_no_shows'];
/** Pausas rápidas no app (até 90 dias; REQ-SER-040). */
const PAUSE_WEEKS = [2, 4, 8] as const;
const DAY_MS = 86_400_000;
const untilInWeeks = (weeks: number) => new Date(Date.now() + weeks * 7 * DAY_MS).toISOString().slice(0, 10);

/**
 * C14 · Minhas séries (Spec 013, T016): regra, estado, próximas vezes e conflitos, com a escolha de outro
 * horário (US2); pausar por 2, 4 ou 8 semanas, retomar e encerrar com o total de multas antes (US4, T030).
 * Nomes, progresso, saldo do pacote e troca da forma de pagamento, que já vem aberta quando o pacote acaba
 * (T048; REQ-SER-044; Figma 199:1975).
 * Mudança de preço ou política: aviso e "encerrar sem custo" até a primeira vez com os novos termos (T040; D59).
 */
export default function ConsumerMobileSeries() {
  const [items, setItems] = useState<readonly SeriesItem[] | null>(null);
  const [feesFor, setFeesFor] = useState<FeesWarning | null>(null);
  const [packages, setPackages] = useState<Record<string, readonly SeriesPackage[]>>({});
  /** Escolha aberta ou fechada pela pessoa; sem resposta, abre só com a série esperando pagamento. */
  const [paymentOpen, setPaymentOpen] = useState<Record<string, boolean>>({});
  const [paymentError, setPaymentError] = useState<{ readonly seriesId: string; readonly detail: string } | null>(null);
  const packagesOf = (it: SeriesItem) => packages[it.display?.business_slug ?? ''] ?? [];
  const pauseWarned = (seriesId: string, until: string | undefined) => feesFor?.cmd === 'pause' && feesFor.seriesId === seriesId && feesFor.until === until;
  const endWarned = (seriesId: string) => feesFor?.cmd === 'end' && feesFor.seriesId === seriesId;

  const load = useCallback(() => {
    void listMySeries().then((r) => {
      const data = (r.data ?? {}) as { items?: SeriesItem[] };
      const list = r.status === 200 ? (data.items ?? []) : [];
      setItems(list);
      const slugs = [...new Set(list.flatMap((it) => (it.state !== 'ended' && it.display?.business_slug ? [it.display.business_slug] : [])))];
      void Promise.all(slugs.map(async (slug) => [slug, await loadSeriesPackages(slug, t('series.package_choice'))] as const)).then((all) =>
        setPackages(Object.fromEntries(all)),
      );
    });
  }, []);
  useFocusEffect(load);

  async function choose(seriesId: string, sequence: number, index: number) {
    await changeOccurrence(seriesId, sequence, 'choose-alternative', { scope: 'this', alternative_index: index }, { headers: { 'Idempotency-Key': `${seriesId}-${sequence}-${index}` } });
    load();
  }

  async function command(seriesId: string, cmd: 'pause' | 'resume' | 'end', body: CommandBody = {}) {
    const key = `${seriesId}-${cmd}-${body.until ?? ''}-${body.fees_ack === true}${body.without_fees ? '-nofees' : ''}`;
    const r = await seriesCommand(seriesId, cmd, clean(body), { headers: { 'Idempotency-Key': key } });
    const problem = r.data as unknown as { code?: string; detail?: string } | undefined;
    if (r.status === 200) setFeesFor(null);
    else if (problem?.code === FEES_ACK_CODE && cmd !== 'resume') setFeesFor({ seriesId, cmd, until: body.until, detail: problem.detail ?? '' });
    load();
  }

  async function savePayment(seriesId: string, choice: SeriesPaymentChoice) {
    setPaymentError(null);
    const r = await seriesCommand(seriesId, 'change-payment', choice, { headers: { 'Idempotency-Key': `${seriesId}-payment-${Date.now()}` } });
    if (r.status === 200) setPaymentOpen((open) => ({ ...open, [seriesId]: false }));
    else setPaymentError({ seriesId, detail: (r.data as unknown as { detail?: string } | undefined)?.detail ?? t('series.payment_change') });
    load();
  }

  return (
    <SafeAreaView style={s.page} testID="screen-C14">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('series.my_series')}
        </Text>
        {items === null ? (
          <Text style={s.muted}>{t('series.loading')}</Text>
        ) : items.length === 0 ? (
          <Text style={s.muted} testID="c14-empty">
            {t('series.empty')}
          </Text>
        ) : (
          items.map((it) => (
            <View key={it.series_id} style={s.card} testID="c14-series">
              <SeriesHeader series={it} packages={packagesOf(it)} />
              <Text style={s.muted}>{t(`series.state_${it.state}`)}</Text>
              {it.state === 'awaiting_payment' ? (
                <View accessibilityRole="alert" style={s.notice} testID="c14-payment-notice">
                  <Text style={s.strong}>{it.rule?.payment_mode === PACKAGE_MODE ? t('series.payment_ended_title') : t('series.payment_needed_title')}</Text>
                  <Text style={s.rowText}>{t('series.payment_ended_body')}</Text>
                </View>
              ) : null}
              {paymentError?.seriesId === it.series_id ? (
                <Text accessibilityRole="alert" style={s.conflict} testID="c14-payment-error">
                  {paymentError.detail}
                </Text>
              ) : null}
              {it.state === 'ended' ? null : (paymentOpen[it.series_id] ?? it.state === 'awaiting_payment') ? (
                <PaymentForm
                  series={it}
                  packages={packagesOf(it)}
                  onCancel={() => setPaymentOpen({ ...paymentOpen, [it.series_id]: false })}
                  onSave={(choice) => savePayment(it.series_id, choice)}
                />
              ) : (
                <Pressable accessibilityRole="button" style={s.option} onPress={() => setPaymentOpen({ ...paymentOpen, [it.series_id]: true })} testID="c14-payment-open">
                  <Text style={s.rowText}>{t('series.payment_change')}</Text>
                </Pressable>
              )}
              {it.state === 'ended' ? <Text style={s.muted}>{t('series.ended_invite')}</Text> : null}
              {noticeOf(it)?.can_end_without_fees ? (
                <View style={s.occurrence} testID="c14-price-notice">
                  <Text accessibilityRole="alert" style={s.conflict}>
                    {t('series.price_notice', { date: fmt(noticeOf(it)!.new_terms_from) })}
                  </Text>
                  <Pressable accessibilityRole="button" style={s.option} onPress={() => void command(it.series_id, 'end', { without_fees: true })} testID="c14-end-without-fees">
                    <Text style={s.rowText}>{t('series.end_without_fees')}</Text>
                  </Pressable>
                </View>
              ) : null}
              {it.state === 'active'
                ? PAUSE_WEEKS.map((w) => (
                    <Pressable key={w} accessibilityRole="button" style={s.option} onPress={() => void command(it.series_id, 'pause', { until: untilInWeeks(w), fees_ack: pauseWarned(it.series_id, untilInWeeks(w)) || undefined })} testID="c14-pause">
                      <Text style={s.rowText}>{pauseWarned(it.series_id, untilInWeeks(w)) ? t('series.pause_confirm') : t('series.pause_weeks', { n: w })}</Text>
                    </Pressable>
                  ))
                : null}
              {PAUSED_STATES.includes(it.state) ? (
                <Pressable accessibilityRole="button" style={s.option} onPress={() => void command(it.series_id, 'resume')} testID="c14-resume">
                  <Text style={s.rowText}>{t('series.resume')}</Text>
                </Pressable>
              ) : null}
              {it.state !== 'ended' ? (
                <View style={s.occurrence}>
                  {feesFor?.seriesId === it.series_id ? (
                    <Text accessibilityRole="alert" style={s.conflict} testID="c14-fees">
                      {feesFor.detail}
                    </Text>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    style={s.option}
                    onPress={() => void command(it.series_id, 'end', { fees_ack: endWarned(it.series_id) })}
                    testID="c14-end"
                  >
                    <Text style={s.rowText}>{endWarned(it.series_id) ? t('series.end_confirm') : t('series.end')}</Text>
                  </Pressable>
                </View>
              ) : null}
              {it.occurrences
                .filter((o) => o.planned_start && new Date(o.planned_start).getTime() > Date.now())
                .map((o) => (
                  <View key={o.sequence} style={s.occurrence}>
                    <Text style={o.state === 'in_conflict' ? s.conflict : s.rowText}>
                      {t('series.occurrence_number', { n: o.sequence ?? 0 })} · {fmt(o.planned_start!)}
                      {o.state === 'in_conflict' && o.conflict_deadline
                        ? ` · ${t('series.occurrence_in_conflict', { deadline: fmt(o.conflict_deadline) })}`
                        : ''}
                    </Text>
                    {o.state === 'in_conflict'
                      ? (o.alternatives ?? []).map((alt, i) => (
                          <Pressable
                            key={`${alt.start}-${alt.professional_id}`}
                            accessibilityRole="button"
                            accessibilityLabel={`${t('series.choose_alternative')}: ${fmt(alt.start!)}`}
                            style={s.option}
                            onPress={() => void choose(it.series_id, o.sequence ?? 0, i)}
                            testID="c14-alternative"
                          >
                            <Text style={s.rowText}>{fmt(alt.start!)}</Text>
                          </Pressable>
                        ))
                      : null}
                  </View>
                ))}
            </View>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const PACKAGE_MODE = 'package';
const ON_SITE = 'on_site';
const DEPOSIT = 'deposit_per_occurrence';
const brl = (cents: unknown) => (Number(cents) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

/** Nomes, regra, "4 de 10 sessões" e o que resta do pacote. */
function SeriesHeader({ series, packages }: { readonly series: SeriesItem; readonly packages: readonly SeriesPackage[] }) {
  const rule = t('series.rule_summary', { frequency: t(`series.frequency_${series.rule?.frequency ?? 'weekly'}`), time: series.local_time ?? '' });
  const progress = seriesProgress(series);
  const left = series.rule?.payment_mode === PACKAGE_MODE ? packages.find((p) => p.account_id === series.rule?.package_account_id)?.available : undefined;
  return (
    <>
      {series.display ? (
        <>
          <Text style={s.strong}>
            {series.display.service_name} · {series.display.business_name}
          </Text>
          <Text style={s.muted}>
            {series.display.professional_name} · {rule}
          </Text>
        </>
      ) : (
        <Text style={s.rowText}>{rule}</Text>
      )}
      {progress ? (
        <>
          <View style={s.track} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <View style={[s.fill, { flex: progress.done }]} />
            <View style={[s.rest, { flex: Math.max(0, progress.times - progress.done) }]} />
          </View>
          <Text style={s.muted} testID="c14-progress">
            {t('series.sessions_done', { n: progress.done, total: progress.times })}
          </Text>
        </>
      ) : null}
      {left !== undefined ? (
        <Text style={s.muted} testID="c14-package-left">
          {left === 0 ? t('series.package_empty') : left === 1 ? t('series.package_left_one') : t('series.package_left', { n: left })}
        </Text>
      ) : null}
    </>
  );
}

/** C14 › Trocar a forma de pagamento: outro pacote com sessões, sinal no cartão já autorizado, ou no local. */
function PaymentForm({
  series,
  packages,
  onCancel,
  onSave,
}: {
  readonly series: SeriesItem;
  readonly packages: readonly SeriesPackage[];
  readonly onCancel: () => void;
  readonly onSave: (choice: SeriesPaymentChoice) => Promise<void>;
}) {
  const [card, setCard] = useState<SeriesCard | null>(null);
  const [unconsentedCards, setUnconsentedCards] = useState<readonly SeriesCard[]>([]);
  const [selectedCardId, setSelectedCardId] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [choice, setChoice] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const [busy, setBusy] = useState(false);
  const deposit = series.display?.deposit;
  const blocked = busy || authBusy || !choice || (choice === DEPOSIT && !authorized);

  useEffect(() => {
    let active = true;
    void loadSeriesCard().then(async (found) => {
      if (!active) return;
      if (found) {
        setCard(found);
        return;
      }
      const list = await loadSeriesCards().catch(() => []);
      if (!active) return;
      const pending = list.filter((item) => !item.consent_recurring_at && Boolean(item.card_id));
      setUnconsentedCards(pending);
      if (pending[0]?.card_id) setSelectedCardId(pending[0].card_id);
    });
    return () => {
      active = false;
    };
  }, []);

  async function authorizeCard() {
    const targetId = selectedCardId || unconsentedCards[0]?.card_id;
    const target = unconsentedCards.find((item) => item.card_id === targetId);
    if (!targetId || !target) return;
    setAuthBusy(true);
    setAuthError(null);
    setAuthNotice(null);
    try {
      const r = await authorizeCardForRecurring(targetId);
      if (r.ok) {
        setCard({ ...target, consent_recurring_at: r.consent_recurring_at });
        setUnconsentedCards([]);
        setChoice(DEPOSIT);
        setAuthorized(true);
        setAuthNotice(t('series.payment_authorize_saved_card_ok'));
      } else {
        setAuthError(r.detail ?? t('series.payment_authorize_saved_card_error'));
      }
    } finally {
      setAuthBusy(false);
    }
  }

  const options = [
    ...packages
      .filter((p) => p.available > 0 && p.account_id !== series.rule?.package_account_id)
      .map((p) => ({
        value: p.account_id,
        title: t('series.payment_other_package'),
        detail:
          p.available === 1 ? t('series.payment_other_package_detail_one', { name: p.name }) : t('series.payment_other_package_detail', { name: p.name, n: p.available }),
      })),
    ...(card
      ? [
          {
            value: DEPOSIT,
            title: t('series.payment_deposit'),
            detail: deposit
              ? t('series.payment_deposit_detail', { amount: brl(deposit.amount_cents), brand: card.brand, last4: card.last4 })
              : t('series.payment_deposit_detail_no_amount', { brand: card.brand, last4: card.last4 }),
          },
        ]
      : []),
    { value: ON_SITE, title: t('series.payment_on_site'), detail: t('series.payment_on_site_detail') },
  ];

  async function save() {
    setBusy(true);
    await onSave(
      choice === ON_SITE
        ? { payment_mode: 'on_site' }
        : choice === DEPOSIT
          ? { payment_mode: 'deposit_per_occurrence', authorize_auto_charge: authorized }
          : { payment_mode: 'package', package_account_id: choice },
    ).finally(() => setBusy(false));
  }

  return (
    <View style={s.occurrence} testID="c14-payment-form">
      {authNotice ? (
        <View style={s.notice} testID="c14-authorize-notice">
          <Text style={s.rowText}>{authNotice}</Text>
        </View>
      ) : null}
      {authError ? (
        <Text accessibilityRole="alert" style={s.conflict} testID="c14-authorize-error">
          {authError}
        </Text>
      ) : null}
      <View accessibilityRole="radiogroup" accessibilityLabel={t('series.payment_choice')} style={s.occurrence}>
        {options.map((o) => (
          <Pressable
            key={o.value}
            accessibilityRole="radio"
            accessibilityState={{ selected: choice === o.value }}
            style={[s.option, choice === o.value ? s.optionOn : null]}
            onPress={() => setChoice(o.value)}
          >
            <Text style={s.strong}>{o.title}</Text>
            <Text style={s.muted}>{o.detail}</Text>
          </Pressable>
        ))}
      </View>
      {!card && unconsentedCards.length > 0 ? (
        <View style={s.occurrence} testID="c14-authorize-saved-card">
          <Text style={s.strong}>{t('series.payment_authorize_saved_card_title')}</Text>
          <Text style={s.muted}>{t('series.payment_authorize_saved_card_hint')}</Text>
          {unconsentedCards.map((uc) => (
            <Pressable
              key={uc.card_id}
              accessibilityRole="radio"
              accessibilityState={{ selected: selectedCardId === uc.card_id }}
              style={[s.option, selectedCardId === uc.card_id ? s.optionOn : null]}
              onPress={() => setSelectedCardId(uc.card_id!)}
            >
              <Text style={s.rowText}>
                {t('series.payment_authorize_saved_card_option', { brand: uc.brand, last4: uc.last4 })}
              </Text>
            </Pressable>
          ))}
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: busy || authBusy }}
            disabled={busy || authBusy}
            style={s.secondaryBtn}
            onPress={() => void authorizeCard()}
            testID="c14-authorize-card-btn"
          >
            <Text style={s.strong}>
              {authBusy ? t('series.payment_authorize_saved_card_busy') : t('series.payment_authorize_saved_card_btn')}
            </Text>
          </Pressable>
        </View>
      ) : null}
      {choice === DEPOSIT ? (
        <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: authorized }} style={[s.option, authorized ? s.optionOn : null]} onPress={() => setAuthorized(!authorized)} testID="c14-payment-authorize">
          <Text style={s.rowText}>{t('series.payment_authorize_card')}</Text>
        </Pressable>
      ) : null}
      <View style={s.buttons}>
        <Pressable accessibilityRole="button" style={s.secondaryBtn} onPress={onCancel}>
          <Text style={s.strong}>{t('series.payment_not_now')}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: blocked }}
          disabled={blocked}
          style={[s.primaryBtn, blocked ? s.disabledBtn : null]}
          onPress={() => void save()}
          testID="c14-payment-save"
        >
          <Text style={blocked ? s.disabledText : s.primaryText}>{t('series.payment_save_short')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontSize: 22, fontWeight: '700', color: c.text.primary },
  card: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.default, gap: 6 },
  rowText: { fontSize: 15, color: c.text.primary },
  muted: { fontSize: 13, color: c.text.secondary },
  conflict: { fontSize: 15, color: c.feedback.error.DEFAULT },
  occurrence: { gap: 6 },
  option: { padding: 12, borderRadius: 8, borderWidth: 1, borderColor: c.border.default },
  optionOn: { borderColor: c.surface.nav },
  strong: { fontSize: 15, fontWeight: '600', color: c.text.primary },
  notice: { padding: 12, borderRadius: 8, gap: 4, backgroundColor: c.feedback.warning.bg },
  track: { flexDirection: 'row', height: 6, borderRadius: 999, overflow: 'hidden', backgroundColor: c.surface.muted },
  fill: { backgroundColor: c.surface.nav },
  rest: { backgroundColor: c.surface.muted },
  buttons: { flexDirection: 'row', gap: 8 },
  secondaryBtn: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 999, borderWidth: 1, borderColor: c.border.input },
  primaryBtn: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 999, backgroundColor: c.surface.brand },
  primaryText: { fontSize: 15, fontWeight: '600', color: c.text['on-brand'] },
  disabledBtn: { backgroundColor: tokens.state.disabled.bg },
  disabledText: { fontSize: 15, fontWeight: '600', color: tokens.state.disabled.fg },
});
