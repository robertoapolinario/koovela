import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { getClientProfile, lookupCnpj, upsertClientProfile } from '@koovela/sdk/business';
import { SettingsTabs } from '../components/SettingsTabs.tsx';
import { problemDetail } from '../business.ts';

/**
 * Dados cadastrais do Cliente (spec 005 US6, T065; REQ-NEG-060; sem frame no protótipo, ver
 * docs/design/telas-sem-prototipo-005.md): pessoa física (CPF) ou jurídica (CNPJ, com a razão social da
 * consulta pública para confirmar). O documento volta mascarado; nunca em claro.
 */
export const meta = () => [{ title: `${t('business.profile.title')} · Koovela` }];

const TYPES = ['company', 'individual'] as const;
type Profile = { person_type: 'individual' | 'company' | null; document_masked: string | null; legal_name: string | null; trade_name: string | null };

export default function ClientProfile() {
  const [current, setCurrent] = useState<Profile>();
  const [type, setType] = useState<'individual' | 'company'>('company');
  const [doc, setDoc] = useState('');
  const [legal, setLegal] = useState('');
  const [trade, setTrade] = useState('');
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    void getClientProfile().then((r) => {
      if (r.status !== 200) return;
      const p = r.data as unknown as Profile;
      setCurrent(p);
      if (p.person_type) setType(p.person_type);
      setLegal(p.legal_name ?? '');
      setTrade(p.trade_name ?? '');
    });
  }, []);
  async function fromCnpj() {
    const d = doc.replace(/\D/g, '');
    if (d.length !== 14) return;
    const r = await lookupCnpj(d);
    if (r.status === 200) {
      const x = r.data as unknown as { legal_name: string; trade_name: string | null };
      setLegal(x.legal_name);
      setTrade(x.trade_name ?? trade);
      setNotice(t('business.profile.cnpj_found'));
    }
  }
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    const r = await upsertClientProfile({ person_type: type, document: doc.replace(/\D/g, ''), legal_name: legal, ...(trade ? { trade_name: trade } : {}) } as never);
    if (r.status !== 200) return setError(problemDetail(r.data, t('business.error')));
    setCurrent(r.data as unknown as Profile);
    setDoc('');
    setNotice(t('business.profile.saved'));
  }
  return (
    <section className="kv-stack" data-screen-code="P26-client-profile">
      <h1>{t('business.settings.title')}</h1>
      <SettingsTabs />
      <form className="kv-panel kv-stack" onSubmit={save}>
        <h2>{t('business.profile.title')}</h2>
        {current?.document_masked ? <p className="kv-muted">{t('business.profile.current', { doc: current.document_masked })}</p> : null}
        <fieldset className="kv-chips">
          <legend>{t('business.profile.type')}</legend>
          {TYPES.map((p) => (
            <label key={p} className="kv-check">
              <input type="radio" name="type" checked={type === p} onChange={() => setType(p)} />
              <span>{t(`business.profile.type_${p}`)}</span>
            </label>
          ))}
        </fieldset>
        <Field label={type === 'company' ? t('business.profile.cnpj') : t('business.profile.cpf')} name="document" inputMode="numeric" value={doc} onChange={(e) => setDoc(e.target.value)} onBlur={() => void (type === 'company' && fromCnpj())} />
        <Field label={type === 'company' ? t('business.profile.legal_name') : t('business.profile.full_name')} name="legal_name" value={legal} onChange={(e) => setLegal(e.target.value)} />
        <Field label={t('business.profile.trade_name')} name="trade_name" value={trade} onChange={(e) => setTrade(e.target.value)} />
        {notice ? <p role="status">{notice}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        <Button type="submit" disabled={!doc || !legal}>
          {t('business.profile.save')}
        </Button>
      </form>
    </section>
  );
}
