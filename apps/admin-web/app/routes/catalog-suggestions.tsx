import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { adminCreateSuggestion, adminDeleteSuggestion, adminListSuggestions, adminUpdateSuggestion, type SuggestionView } from '@koovela/sdk/catalog';

/**
 * G · Sugestões por vertical (spec 006, T018; REQ-CAT-004):
 * cadastro, ordenação, ativação/desativação e remoção de sugestões de serviço por área (sem preço),
 * acessível aos perfis `sre` e `growth` (`admin.catalog.suggestions.manage`).
 */
export const meta = () => [{ title: `${t('catalog.admin_suggestions_title')} · Koovela` }];

type Problem = { detail?: string };

export default function CatalogSuggestions() {
  const [items, setItems] = useState<SuggestionView[]>([]);
  const [vertical, setVertical] = useState('');
  const [form, setForm] = useState({ vertical_code: 'nails', name: '', short_description: '', typical_duration_min: '45', position: '0' });
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    const r = await adminListSuggestions(vertical ? { vertical_code: vertical } : undefined).catch(() => undefined);
    if (r?.status === 200) setItems(r.data.items);
  }, [vertical]);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    const r = await adminCreateSuggestion({
      vertical_code: form.vertical_code.trim(),
      name: form.name.trim(),
      short_description: form.short_description.trim(),
      typical_duration_min: Number(form.typical_duration_min),
      position: Number(form.position),
    });
    if (r.status !== 201) return setError((r.data as Problem | undefined)?.detail ?? t('business.error'));
    setNotice(`${r.data.name} · ${t('catalog.save')}`);
    setForm({ ...form, name: '', short_description: '' });
    await load();
  }

  return (
    <section className="kv-stack" data-screen-code="G-catalog-suggestions">
      <h1>{t('catalog.admin_suggestions_title')}</h1>
      <div className="kv-row">
        <Field label={t('catalog.admin_filter_vertical')} name="filter_vertical" value={vertical} onChange={(e) => setVertical(e.target.value)} />
      </div>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}

      <div className="kv-split">
        <ul className="kv-plain kv-stack">
          {items.map((sg) => (
            <li key={sg.suggestion_id} className="kv-panel kv-device">
              <div className="kv-cell-text">
                <strong>{sg.name}</strong>
                <small>
                  {t('catalog.admin_suggestion_meta', {
                    vertical: sg.vertical_code,
                    duration: t('public.duration_min', { min: sg.typical_duration_min }),
                    position: sg.position,
                  })}
                </small>
              </div>
              <div className="kv-row">
                <button
                  type="button"
                  className="kv-link-button"
                  onClick={() => void adminUpdateSuggestion(sg.suggestion_id, { enabled: !sg.enabled }).then(() => load())}
                >
                  {sg.enabled ? t('catalog.disable') : t('catalog.enable')}
                </button>
                <button
                  type="button"
                  className="kv-link-button kv-danger"
                  onClick={() => void adminDeleteSuggestion(sg.suggestion_id).then(() => load())}
                >
                  {t('catalog.delete')}
                </button>
              </div>
            </li>
          ))}
        </ul>

        <form className="kv-panel kv-stack" onSubmit={create}>
          <h2>{t('catalog.admin_new_suggestion')}</h2>
          <Field label={t('catalog.admin_vertical_code')} name="vertical_code" value={form.vertical_code} onChange={(e) => setForm({ ...form, vertical_code: e.target.value })} />
          <Field label={t('catalog.name')} name="name" value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <Field label={t('catalog.description')} name="short_description" value={form.short_description} maxLength={1000} onChange={(e) => setForm({ ...form, short_description: e.target.value })} />
          <Field label={t('catalog.duration')} name="typical_duration_min" type="number" step={5} min={5} max={720} value={form.typical_duration_min} onChange={(e) => setForm({ ...form, typical_duration_min: e.target.value })} />
          <Field label={t('catalog.admin_position')} name="position" type="number" min={0} value={form.position} onChange={(e) => setForm({ ...form, position: e.target.value })} />
          <Button type="submit" disabled={!form.name.trim() || !form.vertical_code.trim()}>
            {t('catalog.save')}
          </Button>
        </form>
      </div>
    </section>
  );
}
