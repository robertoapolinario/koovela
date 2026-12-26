import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { changeOccurrence, listMySeries, seriesCommand, type Series } from '@koovela/sdk/series';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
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
 * Mudança de preço ou política: aviso e "encerrar sem custo" até a primeira vez com os novos termos (T040; D59).
 */
export default function ConsumerMobileSeries() {
  const [items, setItems] = useState<readonly SeriesItem[] | null>(null);
  const [feesFor, setFeesFor] = useState<FeesWarning | null>(null);
  const pauseWarned = (seriesId: string, until: string | undefined) => feesFor?.cmd === 'pause' && feesFor.seriesId === seriesId && feesFor.until === until;
  const endWarned = (seriesId: string) => feesFor?.cmd === 'end' && feesFor.seriesId === seriesId;

  const load = useCallback(() => {
    void listMySeries().then((r) => {
      const data = (r.data ?? {}) as { items?: SeriesItem[] };
      setItems(r.status === 200 ? (data.items ?? []) : []);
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
              <Text style={s.rowText}>
                {t('series.rule_summary', {
                  frequency: t(`series.frequency_${it.rule?.frequency ?? 'weekly'}`),
                  time: it.local_time ?? '',
                })}
              </Text>
              <Text style={s.muted}>{t(`series.state_${it.state}`)}</Text>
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
                    <Pressable key={w} accessibilityRole="button" style={s.option} onPress={() => void command(it.series_id, 'pause', { until: untilInWeeks(w), fees_ack: pauseWarned(it.series_id, untilInWeeks(w)) })} testID="c14-pause">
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
});
