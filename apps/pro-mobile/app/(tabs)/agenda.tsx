import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import {
  checkInAppointment,
  checkOutAppointment,
  getMyAgenda,
  markAppointmentNoShow,
  type StaffAppointmentDetail,
} from '@koovela/sdk/appointments';
import { listMySeriesMarks } from '@koovela/sdk/series';
import { router, type Href } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CareAlertBanner } from '../../src/care-notes/care-alert-banner';
import { careNoteHref } from '../../src/care-notes/href';
import { LastNote } from '../../src/care-notes/last-note';
import { flushOfflineQueue, getOfflineAgendaStorage } from '../../src/offline/agenda-store.ts';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;
const fmtDate = (iso: string) => new Date(iso).toLocaleString('pt-BR');
const OFFLINE_AGENDA_KEY = 'self';

/** A marca da série vai junto com o item no cache, para aparecer também sem rede. */
type AgendaItem = StaffAppointmentDetail & { readonly series_mark?: { readonly sequence: number; readonly occurrence_count: number | null } | undefined };

/** "Escova · série 3/10" (Figma K01 199:4425). */
function headline(it: AgendaItem): string {
  const m = it.series_mark;
  if (!m) return it.service_name;
  return `${it.service_name} · ${m.occurrence_count ? t('series.mark_of', { n: m.sequence, total: m.occurrence_count }) : t('series.mark', { n: m.sequence })}`;
}

/**
 * K01 (Agenda 7 dias com cache local) + K02 (detalhe e ações de atendimento com fila offline idempotente) (Spec 009),
 * com a marca "série n/N" (Spec 013, T048; REQ-SER-051).
 */
export default function ProAgendaScreen() {
  const careNotesOn = useFlag('engagement.care_notes');
  const [items, setItems] = useState<AgendaItem[]>([]);
  const [selected, setSelected] = useState<StaffAppointmentDetail | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncedAt, setSyncedAt] = useState<string | null>(null);

  const load = useCallback(async () => {
    const storage = await getOfflineAgendaStorage();
    const syncResult = await flushOfflineQueue(storage).catch(() => ({ synced: 0, conflicts: 0 }));
    void syncResult;
    try {
      const r = await getMyAgenda({ days: 7 });
      if (r.status === 200 && Array.isArray(r.data?.items)) {
        setItems(r.data.items);
        setSyncedAt(r.data.synced_at);
        setOfflineMode(false);
        await storage.saveCachedAgenda(OFFLINE_AGENDA_KEY, r.data.synced_at, r.data.items);
        // A agenda não depende das séries: sem a marca, o atendimento segue igual.
        const m = await listMySeriesMarks().catch(() => undefined);
        if (m?.status === 200 && Array.isArray(m.data?.items) && m.data.items.length > 0) {
          const marks = new Map(m.data.items.map((x) => [x.appointment_id, x]));
          const marked: AgendaItem[] = r.data.items.map((it) => ({ ...it, series_mark: marks.get(it.appointment_id) }));
          setItems(marked);
          await storage.saveCachedAgenda(OFFLINE_AGENDA_KEY, r.data.synced_at, marked);
        }
      }
    } catch {
      setOfflineMode(true);
      const cached = await storage.loadCachedAgenda(OFFLINE_AGENDA_KEY);
      if (cached) {
        setItems(cached.items);
        setSyncedAt(cached.synced_at);
      }
    }
    const q = await storage.listQueuedCommands();
    setPendingCount(q.length);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function runAttendance(apptId: string, action: 'check_in' | 'check_out' | 'no_show') {
    const key = `pro-${action}-${apptId}-${Date.now()}`;
    const recordedAt = new Date().toISOString();
    const storage = await getOfflineAgendaStorage();
    try {
      const res =
        action === 'check_in'
          ? await checkInAppointment(apptId, { recorded_at: recordedAt, recorded_offline: false }, { headers: { 'Idempotency-Key': key } })
          : action === 'check_out'
            ? await checkOutAppointment(apptId, { recorded_at: recordedAt, recorded_offline: false }, { headers: { 'Idempotency-Key': key } })
            : await markAppointmentNoShow(apptId, {}, { headers: { 'Idempotency-Key': key } });
      if (res.status === 200) {
        setSelected(res.data as unknown as StaffAppointmentDetail);
        await load();
        return;
      }
    } catch {
      await storage.enqueueCommand({
        idempotency_key: key,
        appointment_id: apptId,
        action,
        recorded_at: recordedAt,
        created_at: recordedAt,
      });
      setOfflineMode(true);
      setPendingCount((n) => n + 1);
    }
  }

  return (
    <SafeAreaView style={s.page} testID={selected ? 'screen-K02' : 'screen-K01'}>
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('appointments.my_pro_agenda')}
        </Text>
        {offlineMode ? (
          <Text style={s.offline} testID="k01-offline-banner">
            {t('appointments.offline_banner', { count: pendingCount })}
          </Text>
        ) : pendingCount > 0 ? (
          <Text style={s.muted} testID="k01-pending-queue">
            {t('appointments.pending_queue', { count: pendingCount })}
          </Text>
        ) : null}
        {syncedAt ? <Text style={s.muted}>{t('appointments.synced_at', { time: fmtDate(syncedAt) })}</Text> : null}

        {selected ? (
          <View style={s.card} testID="k02-card">
            <Text style={s.cardTitle}>{selected.service_name}</Text>
            <Text style={s.muted}>
              {selected.consumer_display_name ?? t('appointments.client_fallback')} · {selected.state}
            </Text>
            {careNotesOn ? <CareAlertBanner consumerId={selected.consumer_id} businessId={selected.business_id} manage /> : null}
            {careNotesOn ? <LastNote consumerId={selected.consumer_id} consumerName={selected.consumer_display_name ?? t('appointments.client_fallback')} businessId={selected.business_id} /> : null}
            {selected.note ? <Text style={s.rowText}>{t('appointments.note_short', { note: selected.note })}</Text> : null}
            <View style={s.actions}>
              {selected.state === 'CONFIRMADO' ? (
                <>
                  <Pressable style={s.primaryBtn} onPress={() => void runAttendance(selected.appointment_id, 'check_in')} testID="k02-checkin">
                    <Text style={s.primaryText}>{t('appointments.check_in')}</Text>
                  </Pressable>
                  <Pressable style={s.secBtn} onPress={() => void runAttendance(selected.appointment_id, 'no_show')} testID="k02-noshow">
                    <Text style={s.rowText}>{t('appointments.no_show')}</Text>
                  </Pressable>
                </>
              ) : null}
              {selected.state === 'EM_ATENDIMENTO' ? (
                <Pressable style={s.primaryBtn} onPress={() => void runAttendance(selected.appointment_id, 'check_out')} testID="k02-checkout">
                  <Text style={s.primaryText}>{t('appointments.finish_attendance')}</Text>
                </Pressable>
              ) : null}
              {selected.state === 'EM_ATENDIMENTO' || selected.state === 'CONCLUIDO' ? (
                <Pressable
                  accessibilityRole="button"
                  style={s.secBtn}
                  onPress={() => router.push(`/agenda/payment?appointment_id=${selected.appointment_id}` as Href)}
                  testID="k02-payment"
                >
                  <Text style={s.rowText}>{t('payments.on_site.open_btn')}</Text>
                </Pressable>
              ) : null}
              {careNotesOn && (selected.state === 'EM_ATENDIMENTO' || selected.state === 'CONCLUIDO') ? (
                <Pressable accessibilityRole="button" style={s.secBtn} onPress={() => router.push(careNoteHref({ appointmentId: selected.appointment_id, consumerId: selected.consumer_id, consumerName: selected.consumer_display_name, businessId: selected.business_id }))} testID="k02-care-note">
                  <Text style={s.rowText}>{t('care_notes.open_btn')}</Text>
                </Pressable>
              ) : null}
              <Pressable style={s.secBtn} onPress={() => setSelected(null)}>
                <Text style={s.rowText}>{t('appointments.back')}</Text>
              </Pressable>
            </View>
          </View>
        ) : items.length === 0 ? (
          <Text style={s.muted}>{t('appointments.empty_pro_agenda_short')}</Text>
        ) : (
          items.map((it) => (
            <Pressable key={it.appointment_id} style={s.card} onPress={() => setSelected(it)} testID="k01-item">
              <Text style={s.cardTitle}>{headline(it)}</Text>
              <Text style={s.muted}>
                {fmtDate(it.start_at)} · {it.consumer_display_name ?? t('appointments.client_fallback')} · {it.state}
              </Text>
            </Pressable>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  card: { padding: 14, borderRadius: 10, borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, gap: 6 },
  cardTitle: { fontFamily: fontFamilyFor(600), fontSize: 16, color: c.text.primary },
  rowText: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 13, color: c.text.secondary },
  offline: { fontFamily: fontFamilyFor(600), fontSize: 13, color: c.feedback.warning.DEFAULT, backgroundColor: c.feedback.warning.bg, padding: 8, borderRadius: 6 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  primaryBtn: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8, backgroundColor: c.surface.brand },
  primaryText: { color: c.surface.card, fontFamily: fontFamilyFor(600) },
  secBtn: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 8, borderWidth: 1, borderColor: c.border.default },
});
