import { useState } from 'react';
import { t } from '@koovela/i18n';
import { HoursEditor } from '../components/HoursEditor.tsx';
import { SettingsTabs } from '../components/SettingsTabs.tsx';
import { useCurrentBusiness } from '../business.ts';

/**
 * P18 · Horário de funcionamento (Figma 13:2682; spec 005 US5, T058; REQ-NEG-030..032): semana por filial
 * com intervalos, feriados sugeridos e exceções, no fuso da filial. O Gerente vê só as filiais dele.
 */
export const meta = () => [{ title: `${t('business.hours.title')} · Koovela` }];

export default function Hours() {
  const { branches } = useCurrentBusiness();
  const [selected, setSelected] = useState<string>();
  const branch = branches.find((b) => b.branch_id === selected) ?? branches.find((b) => b.state !== 'closed');
  return (
    <section className="kv-stack" data-screen-code="P18">
      <div className="kv-team-head">
        <div>
          <h1>{t('business.settings.title')}</h1>
          <p className="kv-muted">{branch ? branch.name : t('business.loading')}</p>
        </div>
        {branches.length > 1 ? (
          <label>
            <span className="kv-visually-hidden">{t('business.hours.branch')}</span>
            <select className="kv-select" aria-label={t('business.hours.branch')} value={branch?.branch_id ?? ''} onChange={(e) => setSelected(e.target.value)}>
              {branches
                .filter((b) => b.state !== 'closed')
                .map((b) => (
                  <option key={b.branch_id} value={b.branch_id}>
                    {b.name}
                  </option>
                ))}
            </select>
          </label>
        ) : null}
      </div>
      <SettingsTabs />
      {branch ? <HoursEditor key={branch.branch_id} branchId={branch.branch_id} /> : null}
    </section>
  );
}
