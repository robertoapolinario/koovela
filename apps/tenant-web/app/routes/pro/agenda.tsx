import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { useFlag } from '@koovela/platform-flags/react';
import {
  checkInAppointment,
  checkOutAppointment,
  getMyAgenda,
  type StaffAppointmentDetail,
} from '@koovela/sdk/appointments';
import { listMySeriesMarks } from '@koovela/sdk/series';
import { Button } from '@koovela/ui-web';
import { CareNotePanel } from '../../components/care-note/CareNotePanel.tsx';

const fmtDate = (iso: string, timeZone?: string) => new Date(iso).toLocaleString('pt-BR', timeZone ? { timeZone } : undefined);

type SeriesMark = { readonly sequence: number; readonly occurrence_count: number | null };
/** Estados em que o Colaborador pode anotar (REQ-ANO-011). */
const NOTE_STATES: ReadonlySet<string> = new Set(['EM_ATENDIMENTO', 'CONCLUIDO']);
const MINUTE_MS = 60_000;

const markText = (m: SeriesMark) => (m.occurrence_count ? t('series.mark_of', { n: m.sequence, total: m.occurrence_count }) : t('series.mark', { n: m.sequence }));
/** "Escova · 40 min · série 3/10" (Figma KD1 199:5051). */
const headline = (it: StaffAppointmentDetail, mark: SeriesMark | undefined) =>
  [it.service_name, t('series.minutes', { n: Math.round((Date.parse(it.end_at) - Date.parse(it.start_at)) / MINUTE_MS) }), ...(mark ? [markText(mark)] : [])].join(' · ');

export function meta() {
  return [{ title: 'Minha agenda · Profissional · Koovela' }];
}

/** KD1 · Agenda enxuta do colaborador (até 7 dias) e KD2 detalhe com check-in/out em /pro (Spec 009), com a marca "série n/N" (Spec 013, T048). */
export default function ProWebAgenda() {
  const careNotesOn = useFlag('engagement.care_notes');
  const [items, setItems] = useState<StaffAppointmentDetail[]>([]);
  const [opened, setSelected] = useState<StaffAppointmentDetail | null>(null);
  const [marks, setMarks] = useState<ReadonlyMap<string, SeriesMark>>(new Map());
  // Depois do check-in, o detalhe aberto acompanha o novo estado.
  const selected = opened ? (items.find((it) => it.appointment_id === opened.appointment_id) ?? opened) : null;
  const [syncedAt, setSyncedAt] = useState<string | null>(null);

  const load = useCallback(async () => {
    const r = await getMyAgenda({ days: 7 });
    if (r.status === 200 && Array.isArray(r.data?.items)) {
      setItems(r.data.items);
      setSyncedAt(r.data.synced_at);
    }
    // A agenda não depende das séries: sem a marca, o atendimento segue igual.
    const m = await listMySeriesMarks().catch(() => undefined);
    if (m?.status === 200 && Array.isArray(m.data?.items)) setMarks(new Map(m.data.items.map((x) => [x.appointment_id, x])));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className="kv-panel kv-stack" data-screen-code={selected ? 'KD2' : 'KD1'}>
      <h1>{t('appointments.my_pro_agenda')}</h1>
      {syncedAt ? <p className="kv-muted">{t('appointments.synced_at', { time: fmtDate(syncedAt) })}</p> : null}
      {items.length === 0 ? (
        <p className="kv-muted">{t('appointments.empty_pro_agenda')}</p>
      ) : (
        <ul className="kv-plain kv-stack">
          {items.map((it) => (
            <li key={it.appointment_id} className="kv-device">
              <div className="kv-row">
                <div>
                  <strong>{headline(it, marks.get(it.appointment_id))}</strong> · {it.consumer_display_name ?? t('appointments.client_fallback')}
                  <p className="kv-muted">
                    {fmtDate(it.start_at, it.timezone)} · {it.state}
                  </p>
                </div>
                <div className="kv-row">
                  <Button type="button" variant="secondary" onClick={() => setSelected(it)}>
                    {t('appointments.view_details')}
                  </Button>
                  {it.state === 'CONFIRMADO' ? (
                    <Button
                      type="button"
                      variant="primary"
                      onClick={() =>
                        void checkInAppointment(it.appointment_id, {}, { headers: { 'Idempotency-Key': crypto.randomUUID() } }).then(
                          () => void load(),
                        )
                      }
                    >
                      {t('appointments.check_in')}
                    </Button>
                  ) : null}
                  {it.state === 'EM_ATENDIMENTO' ? (
                    <Button
                      type="button"
                      variant="primary"
                      onClick={() =>
                        void checkOutAppointment(it.appointment_id, {}, { headers: { 'Idempotency-Key': crypto.randomUUID() } }).then(
                          () => void load(),
                        )
                      }
                    >
                      {t('appointments.check_out_short')}
                    </Button>
                  ) : null}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {selected ? (
        <div className="kv-panel kv-stack" data-testid="kd2-detail">
          <h2>{t('appointments.kd2_title', { service: selected.service_name })}</h2>
          <p>{selected.note ?? t('appointments.no_notes')}</p>
          {careNotesOn && NOTE_STATES.has(selected.state) ? (
            <CareNotePanel
              key={selected.appointment_id}
              appointmentId={selected.appointment_id}
              consumerId={selected.consumer_id}
              consumerName={selected.consumer_display_name ?? t('appointments.client_fallback')}
              businessId={selected.business_id}
            />
          ) : null}
          <Button type="button" variant="secondary" onClick={() => setSelected(null)}>
            {t('appointments.close')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
