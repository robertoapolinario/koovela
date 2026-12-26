import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { t } from '@koovela/i18n';
import { getSeriesSettings, updateSeriesSettings, type SeriesSettings } from '@koovela/sdk/series';
import { Alert, Button, Chip, Skeleton, Switch } from '@koovela/ui-web';
import { problemDetail, useCurrentBusiness } from '../business.ts';

/** Faltas seguidas até pausar: de 1 a 5 (REQ-SER-043). */
const THRESHOLDS = [1, 2, 3, 4, 5] as const;
const SWITCH_ID = 'series-consumer-create';
const HINT_ID = 'series-consumer-create-hint';

export function meta() {
  return [{ title: `${t('series.settings_title')} · Koovela` }];
}

/**
 * P06 › Configuração das séries (Spec 013, T047; REQ-SER-002/043; Figma 198:12309): se o cliente pode criar
 * séries e quantas faltas seguidas pausam a série. Vale para todas as filiais e só o Proprietário lê e grava.
 */
export default function SeriesSettingsPage() {
  const { business } = useCurrentBusiness();
  const businessId = business?.business_id;
  const [settings, setSettings] = useState<SeriesSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!businessId) return;
    void getSeriesSettings({ business_id: businessId })
      .catch(() => undefined)
      .then((r) => {
        if (r?.status === 200) setSettings(r.data);
        else setError(problemDetail(r?.data, t('series.settings_error')));
      });
  }, [businessId]);

  function change(patch: Partial<SeriesSettings>) {
    setSaved(false);
    setSettings((s) => (s ? { ...s, ...patch } : s));
  }

  async function save() {
    if (!businessId || !settings) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const r = await updateSeriesSettings({
        business_id: businessId,
        consumer_create_allowed: settings.consumer_create_allowed,
        no_show_pause_threshold: settings.no_show_pause_threshold,
      });
      if (r.status === 200) {
        setSettings(r.data);
        setSaved(true);
      } else setError(problemDetail(r.data, t('series.settings_error')));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="kv-stack" data-screen-code="P06-settings">
      <p>
        <Link to="/series" className="kv-auth-link">
          {t('series.manage_title')}
        </Link>
      </p>
      <div className="kv-split">
        <div>
          <h1>{t('series.settings_title')}</h1>
          <p className="kv-muted">{t('series.settings_subtitle')}</p>
        </div>
        <Button type="button" variant="primary" disabled={!settings || busy} loading={busy} onClick={() => void save()} data-testid="series-settings-save">
          {t('series.settings_save')}
        </Button>
      </div>
      {error ? <Alert tone="error" title={error} /> : null}
      {saved ? <Alert tone="success" title={t('series.settings_saved')} /> : null}
      {settings ? (
        <div className="kv-panel kv-stack">
          <h2>{t('series.settings_who')}</h2>
          <div className="kv-split">
            <label htmlFor={SWITCH_ID}>{t('series.settings_consumer_create')}</label>
            <Switch
              id={SWITCH_ID}
              aria-describedby={HINT_ID}
              checked={settings.consumer_create_allowed}
              onCheckedChange={(consumer_create_allowed) => change({ consumer_create_allowed })}
            />
          </div>
          <p id={HINT_ID} className="kv-muted">
            {t('series.settings_consumer_create_hint')}
          </p>
          <fieldset className="kv-chips" data-testid="series-threshold">
            <legend>{t('series.settings_threshold')}</legend>
            {THRESHOLDS.map((n) => (
              <Chip key={n} label={String(n)} selected={settings.no_show_pause_threshold === n} onClick={() => change({ no_show_pause_threshold: n })} />
            ))}
          </fieldset>
          <p className="kv-muted">{t('series.settings_threshold_hint')}</p>
        </div>
      ) : error ? null : (
        <Skeleton shape="card" />
      )}
    </section>
  );
}
