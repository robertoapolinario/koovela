import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { createPlatformAdmin, deactivatePlatformAdmin, listPlatformAdmins, type ListPlatformAdmins200 } from '@koovela/sdk/identity';

/**
 * Contas da Gestão (spec 003, T067; REQ-IDN-028): lista, criação (link de ativação por e-mail) e
 * desativação (as sessões caem; lembrete de rotação de segredos). Só o SRE (matriz). Sem frame próprio
 * no protótipo: componentes da 001 (Campo 3:33, Botão 3:19, Selo de status 3:57) no layout do
 * back-office (Barra lateral · Back-office 4:312).
 */
export const meta = () => [{ title: `${t('admin.accounts.title')} · Koovela` }];

type Profile = 'support' | 'finance_ops' | 'growth' | 'sre';
const PROFILES: readonly Profile[] = ['support', 'finance_ops', 'growth', 'sre'];
type Problem = { detail?: string };

export default function Contas() {
  const [list, setList] = useState<ListPlatformAdmins200['accounts']>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [profile, setProfile] = useState<Profile>('support');
  const [level, setLevel] = useState<'n1' | 'n2'>('n1');
  const load = useCallback(async () => {
    const r = await listPlatformAdmins();
    if (r.status === 200) setList(r.data.accounts);
    else setError(t('admin.accounts.login_required'));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    const r = await createPlatformAdmin({ email: email.trim(), ...(name.trim() ? { display_name: name.trim() } : {}), profile, ...(profile === 'support' ? { support_level: level } : {}) });
    if (r.status !== 201) return setError((r.data as Problem | undefined)?.detail ?? t('staff.login.error'));
    setNotice(t('admin.accounts.created'));
    setEmail('');
    setName('');
    await load();
  }

  async function deactivate(id: string) {
    setError(undefined);
    const r = await deactivatePlatformAdmin(id);
    if (r.status !== 204) return setError((r.data as Problem | undefined)?.detail ?? t('staff.login.error'));
    setNotice(t('admin.accounts.deactivated'));
    await load();
  }

  return (
    <main id="conteudo" className="kv-main kv-team" data-screen-code="G-contas">
      <div className="kv-team-head">
        <div>
          <h1>{t('admin.accounts.title')}</h1>
          <p className="kv-muted">{t('admin.accounts.subtitle')}</p>
        </div>
      </div>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? (
        <p role="alert">
          {error} <a href="/entrar">{t('staff.login.submit')}</a>
        </p>
      ) : null}
      <form className="kv-panel kv-stack" onSubmit={create} aria-label={t('admin.accounts.new')} noValidate>
        <h2>{t('admin.accounts.new')}</h2>
        <Field label={t('staff.login.email')} name="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <Field label={t('staff.invite.name')} name="name" value={name} onChange={(e) => setName(e.target.value)} />
        <label className="kv-field">
          <span>{t('admin.accounts.profile')}</span>
          <select className="kv-select" value={profile} onChange={(e) => setProfile(e.target.value as Profile)}>
            {PROFILES.map((p) => (
              <option key={p} value={p}>
                {t(`admin.profiles.${p}`)}
              </option>
            ))}
          </select>
        </label>
        {profile === 'support' ? (
          <label className="kv-field">
            <span>{t('admin.accounts.level')}</span>
            <select className="kv-select" value={level} onChange={(e) => setLevel(e.target.value as 'n1' | 'n2')}>
              <option value="n1">{t('admin.levels.n1')}</option>
              <option value="n2">{t('admin.levels.n2')}</option>
            </select>
          </label>
        ) : null}
        <Button type="submit" disabled={!email}>
          {t('admin.accounts.create')}
        </Button>
      </form>
      <table className="kv-table">
        <thead>
          <tr>
            <th scope="col">{t('admin.accounts.col_account')}</th>
            <th scope="col">{t('admin.accounts.profile')}</th>
            <th scope="col">{t('admin.accounts.col_state')}</th>
            <th scope="col">
              <span className="kv-visually-hidden">{t('staff.team.col_actions')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {list?.map((a) => (
            <tr key={a.account_id}>
              <td>
                <span className="kv-cell-text">
                  <strong>{a.display_name}</strong>
                  <small>{a.email}</small>
                </span>
              </td>
              <td>
                {t(`admin.profiles.${a.profile}`)}
                {a.support_level ? ` ${a.support_level.toUpperCase()}` : ''}
              </td>
              <td>
                <span className="kv-badge" data-status={a.state === 'active' ? 'confirmed' : 'pending'}>
                  {t(`admin.states.${a.state}`)}
                </span>
                {a.state === 'active' && !a.mfa_enrolled ? <small className="kv-block">{t('admin.accounts.no_mfa')}</small> : null}
              </td>
              <td className="kv-actions">
                {a.state !== 'deactivated' ? (
                  <button type="button" className="kv-link-button" onClick={() => void deactivate(a.account_id)}>
                    {t('admin.accounts.deactivate')}
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </main>
  );
}
