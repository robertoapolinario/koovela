import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { inviteTeamMember, listTeam, removeTeamMember, revokeInvitation, revokeTeamMemberSessions, type ListTeam200 } from '@koovela/sdk/identity';
import more from '../assets/more.svg';
import users from '../assets/users.svg';

/**
 * P15 · Colaboradores (Figma 13:1926; spec 003 US3, T056): equipe do tenant ativo e convites, com quem
 * aceitou e quando; convidar, revogar convite pendente, encerrar sessões e remover. As colunas de
 * vínculo, comissão, ocupação e avaliação do protótipo são das specs 007 e 016.
 */
export const meta = () => [{ title: `${t('staff.team.title')} · Koovela` }];

type Role = 'owner' | 'manager' | 'receptionist' | 'professional';
const ROLES: readonly Role[] = ['professional', 'receptionist', 'manager', 'owner'];
type Problem = { detail?: string };
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('');
const fmtDate = (iso: string) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));

export default function Team() {
  const [team, setTeam] = useState<ListTeam200>();
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [inviting, setInviting] = useState(false);
  const [menu, setMenu] = useState<string>();

  const load = useCallback(async () => {
    const r = await listTeam();
    if (r.status === 401) return setError(t('staff.login.title'));
    if (r.status === 200) setTeam(r.data);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<{ status: number; data: unknown }>, ok: string) => {
    setMenu(undefined);
    setError(undefined);
    const r = await fn();
    if (r.status >= 300) return setError((r.data as Problem | undefined)?.detail ?? t('staff.login.error'));
    setNotice(ok);
    await load();
  };

  const pending = team?.invitations.filter((i) => i.state === 'pending' || i.state === 'expired') ?? [];
  const acceptedBy = new Map((team?.invitations ?? []).filter((i) => i.state === 'accepted' && i.accepted_by).map((i) => [i.accepted_by as string, i]));

  return (
    <section className="kv-team" data-screen-code="P15">
      <div className="kv-team-head">
        <div>
          <h1>{t('staff.team.title')}</h1>
          <p className="kv-muted">{t('staff.team.subtitle', { count: team?.members.length ?? 0 })}</p>
        </div>
        <Button type="button" onClick={() => setInviting(true)}>
          {t('staff.team.invite')}
        </Button>
      </div>
      <div className="kv-tabs" role="presentation">
        <span aria-current="page">{t('staff.team.tab')}</span>
      </div>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? (
        <p role="alert">
          {error} <a href="/entrar">{t('staff.login.submit')}</a>
        </p>
      ) : null}
      {inviting ? <InviteForm onClose={() => setInviting(false)} onSent={() => void act(async () => ({ status: 200, data: null }), t('staff.team.invited'))} /> : null}
      <table className="kv-table">
        <thead>
          <tr>
            <th scope="col">{t('staff.team.col_member')}</th>
            <th scope="col">{t('staff.team.col_branches')}</th>
            <th scope="col">{t('staff.team.col_status')}</th>
            <th scope="col">
              <span className="kv-visually-hidden">{t('staff.team.col_actions')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {team?.members.map((m) => {
            const inv = acceptedBy.get(m.display_name);
            return (
              <tr key={m.membership_id}>
                <td>
                  <span className="kv-avatar" aria-hidden="true">
                    {initials(m.display_name)}
                  </span>
                  <span className="kv-cell-text">
                    <strong>{m.display_name}</strong>
                    <small>{t(`staff.roles.${m.role}`)}</small>
                  </span>
                </td>
                <td>{m.branch_ids.length ? m.branch_ids.length : t('staff.team.all_branches')}</td>
                <td>
                  <span className="kv-badge" data-status="confirmed">
                    {t('staff.team.confirmed')}
                  </span>
                  {inv?.accepted_at ? <small className="kv-block">{t('staff.team.accepted_by', { name: inv.accepted_by, date: fmtDate(inv.accepted_at) })}</small> : null}
                </td>
                <td className="kv-actions">
                  <button type="button" className="kv-icon-button" aria-label={t('staff.team.actions', { name: m.display_name })} aria-expanded={menu === m.membership_id} onClick={() => setMenu(menu === m.membership_id ? undefined : m.membership_id)}>
                    <img src={more} alt="" width={20} height={20} />
                  </button>
                  {menu === m.membership_id ? (
                    <div className="kv-menu" role="menu">
                      <button type="button" role="menuitem" onClick={() => void act(() => revokeTeamMemberSessions(m.membership_id), t('staff.team.sessions_ended'))}>
                        {t('staff.team.end_sessions')}
                      </button>
                      <button type="button" role="menuitem" onClick={() => void act(() => removeTeamMember(m.membership_id), t('staff.team.removed'))}>
                        {t('staff.team.remove')}
                      </button>
                    </div>
                  ) : null}
                </td>
              </tr>
            );
          })}
          {pending.map((i) => (
            <tr key={i.invitation_id}>
              <td>
                <span className="kv-avatar" aria-hidden="true">
                  {i.email.slice(0, 2).toUpperCase()}
                </span>
                <span className="kv-cell-text">
                  <strong>{i.email}</strong>
                  <small>{t(`staff.roles.${i.role}`)}</small>
                </span>
              </td>
              <td>—</td>
              <td>
                <span className="kv-badge" data-status="pending">
                  {i.state === 'expired' ? t('staff.team.expired') : t('staff.team.pending')}
                </span>
              </td>
              <td className="kv-actions">
                <button type="button" className="kv-link-button" onClick={() => void act(() => revokeInvitation(i.invitation_id), t('staff.team.revoked'))}>
                  {t('staff.team.revoke')}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="kv-info">
        <img src={users} alt="" width={18} height={18} />
        {t('staff.team.note')}
      </p>
    </section>
  );
}

function InviteForm({ onClose, onSent }: { readonly onClose: () => void; readonly onSent: () => void }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('professional');
  const [branches, setBranches] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const ids = branches.split(',').map((s) => s.trim()).filter(Boolean);
      const r = await inviteTeamMember({ email: email.trim(), role, ...(ids.length ? { branch_ids: ids } : {}) });
      if (r.status !== 201) return setError((r.data as Problem | undefined)?.detail ?? t('staff.login.error'));
      onSent();
      onClose();
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="kv-panel kv-stack" onSubmit={submit} aria-label={t('staff.team.form_title')} noValidate>
      <h2>{t('staff.team.form_title')}</h2>
      <Field label={t('staff.team.email')} name="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <label className="kv-field">
        <span>{t('staff.team.role')}</span>
        <select className="kv-select" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {t(`staff.roles.${r}`)}
            </option>
          ))}
        </select>
      </label>
      {role === 'manager' || role === 'receptionist' ? <Field label={t('staff.team.branches')} name="branches" value={branches} onChange={(e) => setBranches(e.target.value)} /> : null}
      {error ? <p role="alert">{error}</p> : null}
      <div className="kv-row">
        <Button type="submit" loading={busy} disabled={busy || !email}>
          {t('staff.team.send')}
        </Button>
        <Button type="button" variant="secondary" onClick={onClose}>
          {t('staff.team.cancel')}
        </Button>
      </div>
    </form>
  );
}
