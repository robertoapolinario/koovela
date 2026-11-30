import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { getHealthDepositRange, setHealthDepositRange, supportChangeSlug } from '@koovela/sdk/business';

/**
 * G02 · Tenants, ações mínimas da spec 005 (a tela completa é da 021; sem frame próprio, ver
 * docs/design/telas-sem-prototipo-005.md):
 *   - troca de slug publicado pelo Suporte ou SRE, com justificativa: "trocar" (o antigo redireciona com
 *     301 para sempre) ou "retirar e bloquear" (marca de terceiro ou ofensa) (T041; REQ-NEG-041/042);
 *   - faixa do sinal do consumidor em saúde (DF v0.9 `[D48]`; T048), só SRE: limites pendentes da
 *     PEN-08, sem padrão no código; sem faixa, o sinal não se aplica.
 */
export const meta = () => [{ title: `${t('admin.business.title')} · Koovela` }];

type Problem = { detail?: string };
const toCents = (v: string) => BigInt(Math.round(Number(v.replace(',', '.')) * 100));
const fromCents = (v: unknown) => (Number(v) / 100).toFixed(2);

export default function TenantsActions() {
  const [slug, setSlug] = useState({ old: '', next: '', justification: '', block: false });
  const [range, setRange] = useState({ min: '', max: '', justification: '' });
  const [current, setCurrent] = useState<{ min: string; max: string; version: number } | null>();
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    void getHealthDepositRange().then((r) => setCurrent(r.status === 200 ? { min: fromCents(r.data.min_cents), max: fromCents(r.data.max_cents), version: Number(r.data.version ?? 0) } : null));
  }, []);

  async function changeSlug(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    const r = await supportChangeSlug(slug.old.trim(), { new_slug: slug.next.trim(), justification: slug.justification.trim(), block_old: slug.block });
    if (r.status !== 200) return setError((r.data as Problem | undefined)?.detail ?? t('admin.business.error'));
    setNotice(slug.block ? t('admin.business.slug_blocked', { old: slug.old, next: slug.next }) : t('admin.business.slug_changed', { old: slug.old, next: slug.next }));
    setSlug({ old: '', next: '', justification: '', block: false });
  }
  async function saveRange(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    const r = await setHealthDepositRange({ min_cents: Number(toCents(range.min)), max_cents: Number(toCents(range.max)), currency: 'BRL', justification: range.justification.trim() } as never);
    if (r.status !== 200) return setError((r.data as Problem | undefined)?.detail ?? t('admin.business.error'));
    setCurrent({ min: fromCents(r.data.min_cents), max: fromCents(r.data.max_cents), version: Number(r.data.version ?? 0) });
    setNotice(t('admin.business.range_saved'));
  }

  return (
    <section className="kv-stack" data-screen-code="G02">
      <h1>{t('admin.business.title')}</h1>
      <form className="kv-panel kv-stack" onSubmit={changeSlug} aria-labelledby="slug-title">
        <h2 id="slug-title">{t('admin.business.slug_title')}</h2>
        <p className="kv-muted">{t('admin.business.slug_hint')}</p>
        <Field label={t('admin.business.old_slug')} name="old" value={slug.old} onChange={(e) => setSlug({ ...slug, old: e.target.value.toLowerCase() })} />
        <Field label={t('admin.business.new_slug')} name="next" value={slug.next} onChange={(e) => setSlug({ ...slug, next: e.target.value.toLowerCase() })} />
        <label className="kv-field">
          <span>{t('admin.business.justification')}</span>
          <textarea className="kv-textarea" rows={2} minLength={10} maxLength={500} value={slug.justification} onChange={(e) => setSlug({ ...slug, justification: e.target.value })} />
        </label>
        <label className="kv-check">
          <input type="checkbox" checked={slug.block} onChange={(e) => setSlug({ ...slug, block: e.target.checked })} />
          <span>{t('admin.business.block_old')}</span>
        </label>
        <Button type="submit" disabled={!slug.old || !slug.next || slug.justification.trim().length < 10}>
          {t('admin.business.change_slug')}
        </Button>
      </form>
      <form className="kv-panel kv-stack" onSubmit={saveRange} aria-labelledby="range-title">
        <h2 id="range-title">{t('admin.business.range_title')}</h2>
        <p className="kv-muted">{current ? t('admin.business.range_current', { min: current.min, max: current.max, version: current.version }) : t('admin.business.range_missing')}</p>
        <Field label={t('admin.business.range_min')} name="min" inputMode="decimal" value={range.min} onChange={(e) => setRange({ ...range, min: e.target.value })} />
        <Field label={t('admin.business.range_max')} name="max" inputMode="decimal" value={range.max} onChange={(e) => setRange({ ...range, max: e.target.value })} />
        <label className="kv-field">
          <span>{t('admin.business.justification')}</span>
          <textarea className="kv-textarea" rows={2} minLength={10} maxLength={500} value={range.justification} onChange={(e) => setRange({ ...range, justification: e.target.value })} />
        </label>
        <Button type="submit" disabled={!range.min || !range.max || range.justification.trim().length < 10}>
          {t('admin.business.save_range')}
        </Button>
      </form>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
