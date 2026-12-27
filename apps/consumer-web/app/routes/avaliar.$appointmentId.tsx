import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { t } from '@koovela/i18n';
import { getMyAppointment, type Appointment } from '@koovela/sdk/appointments';
import { createReview, editReview, getMyReview, removeReview, type ReviewContext, type ReviewInput, type ReviewTag } from '@koovela/sdk/reviews';
import { Alert, Avatar, Button, Chip, Icon, Skeleton, Switch } from '@koovela/ui-web';
import { ReviewReply } from '../components/PublicReviews.tsx';

export function meta() {
  return [{ title: `${t('review.page_title')} · Koovela` }];
}

const STARS = [1, 2, 3, 4, 5] as const;
const COMMENT_MAX = 1000;
const EMPTY: Required<Omit<ReviewInput, 'comment'>> & { comment: string } = { rating: 0, tags: [], comment: '', show_first_name: true };

type Screen = 'loading' | 'form' | 'login' | 'unavailable' | 'done';
type Outcome = 'sent' | 'saved' | 'removed';

/** "sábado, 28 nov", no fuso da filial, como no quadro. */
function shortDate(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('pt-BR', { timeZone, weekday: 'long', day: 'numeric', month: 'short' }).formatToParts(new Date(iso));
  const p = (type: string) => parts.find((x) => x.type === type)?.value ?? '';
  return `${p('weekday')}, ${p('day')} ${p('month').replace('.', '')}`;
}

/**
 * W18 · Avaliação pós-atendimento (spec 016, REQ-AVA-001 a 004; Figma 50:737): nota, destaques, comentário e
 * como o nome aparece. Quem já avaliou abre a mesma janela para editar (até 14 dias) ou remover. O título e o
 * serviço vêm da agenda; o que pode ser marcado e quem vai ver vêm das avaliações.
 */
export default function ReviewAppointment() {
  const appointmentId = useParams().appointmentId ?? '';
  const navigate = useNavigate();
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  /** Uma chave por abertura da tela: tocar duas vezes em enviar não cria duas avaliações. */
  const [idempotencyKey] = useState(() => globalThis.crypto.randomUUID());
  const [screen, setScreen] = useState<Screen>('loading');
  const [appointment, setAppointment] = useState<Appointment | null>(null);
  const [context, setContext] = useState<ReviewContext | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [outcome, setOutcome] = useState<Outcome>('sent');
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [review, appt] = await Promise.all([getMyReview(appointmentId).catch(() => null), getMyAppointment(appointmentId).catch(() => null)]);
    if ((review?.status as number | undefined) === 401) return setScreen('login');
    if (review?.status !== 200 || appt?.status !== 200) return setScreen('unavailable');
    setContext(review.data);
    setAppointment(appt.data);
    const mine = review.data.review;
    if (mine) setForm({ rating: mine.rating, tags: mine.tags, comment: mine.comment ?? '', show_first_name: mine.show_first_name });
    setScreen(review.data.can_review || mine ? 'form' : 'unavailable');
  }, [appointmentId]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
  }, []);

  const close = () => void navigate('/appointments');
  const existing = context?.review ?? null;
  const locked = existing !== null && !context?.can_edit;
  const business = appointment?.business?.name ?? '';

  async function run(action: () => Promise<{ status: number; data: unknown }>, done: Outcome) {
    setBusy(true);
    setError(null);
    try {
      const r = await action();
      if ((r.data as { state?: string } | undefined)?.state === 'held') await load();
      else if (r.status < 300) {
        setOutcome(done);
        setScreen('done');
      } else setError((r.data as { detail?: string } | undefined)?.detail ?? t('review.failed'));
    } catch {
      setError(t('review.failed'));
    } finally {
      setBusy(false);
    }
  }
  const input: ReviewInput = { ...form, comment: form.comment.trim() || null };
  const save = () =>
    existing
      ? run(() => editReview(appointmentId, input), 'saved')
      : run(() => createReview(appointmentId, input, { headers: { 'Idempotency-Key': idempotencyKey } }), 'sent');

  const toggle = (tag: ReviewTag) => setForm((f) => ({ ...f, tags: f.tags.includes(tag) ? f.tags.filter((x) => x !== tag) : [...f.tags, tag] }));
  const professional = appointment?.professional.display_name ?? '';

  return (
    <dialog ref={dialog} className="kv-review" data-screen-code="W18" aria-labelledby={`${id}-title`} onClose={close}>
      {screen === 'loading' ? (
        <>
          <h1 id={`${id}-title`}>{t('review.page_title')}</h1>
          <div role="status" aria-label={t('review.loading')}>
            <Skeleton shape="block" />
          </div>
        </>
      ) : screen === 'login' || screen === 'unavailable' ? (
        <>
          <h1 id={`${id}-title`}>{screen === 'login' ? t('review.page_title') : t('review.unavailable_title')}</h1>
          <p>{screen === 'login' ? t('review.login_needed') : context?.blocked_reason && context.blocked_reason !== 'review.already_reviewed' ? t(`errors.${context.blocked_reason}.detail`) : t('review.unavailable')}</p>
          {screen === 'login' ? (
            <Button asChild size="lg">
              <Link to="/entrar">{t('review.login')}</Link>
            </Button>
          ) : (
            <Button type="button" size="lg" onClick={close}>
              {t('review.close')}
            </Button>
          )}
        </>
      ) : screen === 'done' ? (
        <>
          <div role="status">
            <h1 id={`${id}-title`}>{t(`review.${outcome}`)}</h1>
          </div>
          <Button type="button" size="lg" onClick={close}>
            {t('review.close')}
          </Button>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <ModerationNotice context={context} />
          <Avatar name={professional} size={88} />
          <h1 id={`${id}-title`}>{t('review.title', { name: professional.split(' ')[0] })}</h1>
          <p className="kv-review-context">
            {t('review.context', { service: appointment?.service_name, date: appointment ? shortDate(appointment.start_at, appointment.timezone) : '' })}
          </p>

          <fieldset className="kv-review-stars" disabled={locked}>
            <legend className="kv-visually-hidden">{t('review.rating')}</legend>
            {STARS.map((n) => (
              <label key={n} data-on={n <= form.rating}>
                <input type="radio" name="rating" value={n} required checked={form.rating === n} onChange={() => setForm({ ...form, rating: n })} aria-label={t('review.stars', { count: n })} />
                <Icon name="star" />
              </label>
            ))}
          </fieldset>
          <p className="kv-review-word" aria-live="polite">
            {form.rating > 0 ? t(`review.word_${form.rating}`) : ''}
          </p>

          <div className="kv-chip-group" role="group" aria-label={t('review.highlights')}>
            {(context?.available_tags ?? []).map((tag) => (
              <Chip key={tag} label={t(`review.tag_${tag}`)} selected={form.tags.includes(tag)} disabled={locked} onClick={() => toggle(tag)} />
            ))}
          </div>

          <div className="kv-review-comment">
            <label htmlFor={`${id}-comment`}>{t('review.comment')}</label>
            <textarea
              id={`${id}-comment`}
              className="kv-textarea"
              rows={3}
              maxLength={COMMENT_MAX}
              disabled={locked}
              value={form.comment}
              aria-describedby={`${id}-hint`}
              onChange={(e) => setForm({ ...form, comment: e.target.value })}
            />
            <p id={`${id}-hint`}>{t('review.comment_hint')}</p>
          </div>

          <div className="kv-review-name">
            <div>
              <p id={`${id}-name`}>{t('review.show_first_name')}</p>
              <p id={`${id}-audience`}>
                {t(`review.audience_${context?.visibility ?? 'private'}`, {
                  business,
                  author: form.show_first_name && context?.author_preview ? context.author_preview : t('review.anonymous'),
                })}
              </p>
            </div>
            <Switch checked={form.show_first_name} disabled={locked} aria-labelledby={`${id}-name`} aria-describedby={`${id}-audience`} onCheckedChange={(show_first_name) => setForm({ ...form, show_first_name })} />
          </div>

          {error ? <Alert tone="error" title={error} /> : null}
          {context?.reply ? <ReviewReply body={context.reply.body} /> : null}
          {existing && context?.can_edit ? <p className="kv-review-context">{t('review.editable_until', { date: shortDate(existing.editable_until, appointment?.timezone ?? 'America/Sao_Paulo') })}</p> : null}

          {removing ? (
            <div className="kv-review-remove" role="group" aria-label={t('review.remove')}>
              <p>{t('review.remove_confirm')}</p>
              <Button type="button" size="lg" loading={busy} disabled={busy} onClick={() => void run(() => removeReview(appointmentId), 'removed')}>
                {t('review.remove_yes')}
              </Button>
              <Button type="button" variant="secondary" size="lg" disabled={busy} onClick={() => setRemoving(false)}>
                {t('review.remove_no')}
              </Button>
            </div>
          ) : (
            <>
              {locked ? null : (
                <Button type="submit" size="lg" loading={busy} disabled={busy || form.rating === 0}>
                  {existing ? t('review.save') : t('review.send')}
                </Button>
              )}
              {existing && context?.moderation?.status !== 'removed' ? (
                <Button type="button" variant="ghost" size="lg" disabled={busy} onClick={() => setRemoving(true)}>
                  {t('review.remove')}
                </Button>
              ) : null}
            </>
          )}
        </form>
      )}
    </dialog>
  );
}

/** O autor sabe por que a avaliação está retida ou foi removida (REQ-AVA-031 e 033). */
function ModerationNotice({ context }: { readonly context: ReviewContext | null }) {
  const moderation = context?.moderation;
  if (!moderation) return null;
  if (moderation.status === 'held') {
    return (
      <Alert tone="warning" title={t('review.held_title')}>
        {t(`review.held_${moderation.reason}`)} {t(context.can_edit ? 'review.held_next' : 'review.held_wait')}
      </Alert>
    );
  }
  return (
    <Alert tone="error" title={t('review.moderated_title')}>
      {t('review.moderated_reason', { note: moderation.note })} {context.can_edit ? t('review.moderated_next') : null}
    </Alert>
  );
}
