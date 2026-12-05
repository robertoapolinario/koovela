import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { inviteTeamMember, listTeam, removeTeamMember, revokeInvitation, revokeTeamMemberSessions, type ListTeam200 } from '@koovela/sdk/identity';
import { listServices, type ServiceView } from '@koovela/sdk/catalog';
import {
  createProfessional,
  endEngagement,
  listProfessionals,
  setProfessionalServices,
  type EngagementKind,
  type ProfessionalSummary,
} from '@koovela/sdk/workforce';
import { WorkforceTabs } from '../components/workforce/WorkforceTabs.tsx';
import { problemDetail, useCurrentBusiness } from '../business.ts';
import more from '../assets/more.svg';
import users from '../assets/users.svg';

/**
 * P15 · Colaboradores (Figma 13:1926; spec 003 US3 + spec 007 US1/US8):
 * equipe do tenant ativo, convites de acesso e gestão de profissionais agendáveis
 * (vínculo, filiais, serviços habilitados, conselho de saúde e encerramento).
 */
export const meta = () => [{ title: `${t('staff.team.title')} · Koovela` }];

type Role = 'owner' | 'manager' | 'receptionist' | 'professional';
const ROLES: readonly Role[] = ['professional', 'receptionist', 'manager', 'owner'];
const ENGAGEMENTS: readonly EngagementKind[] = ['commissioned', 'pj', 'clt', 'station_lessee'];
type Problem = { detail?: string };
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('');
const fmtDate = (iso: string) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date(iso));

export default function Team() {
  const { business, branches } = useCurrentBusiness();
  const [team, setTeam] = useState<ListTeam200>();
  const [pros, setPros] = useState<ProfessionalSummary[]>([]);
  const [services, setServices] = useState<ServiceView[]>([]);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  const [inviting, setInviting] = useState(false);
  const [addingPro, setAddingPro] = useState(false);
  const [editingServicesFor, setEditingServicesFor] = useState<string>();
  const [selectedServices, setSelectedServices] = useState<string[]>([]);
  const [menu, setMenu] = useState<string>();

  const load = useCallback(async () => {
    const r = await listTeam().catch(() => undefined);
    if (r?.status === 401) return setError(t('staff.login.title'));
    if (r?.status === 200) setTeam(r.data);
    if (business) {
      const [pr, sv] = await Promise.all([
        listProfessionals({ business_id: business.business_id }).catch(() => undefined),
        listServices({ business_id: business.business_id }).catch(() => undefined),
      ]);
      if (pr?.status === 200 && Array.isArray(pr.data?.items)) setPros(pr.data.items);
      if (sv?.status === 200 && Array.isArray(sv.data?.items)) setServices(sv.data.items);
    }
  }, [business]);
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
        <div className="kv-row">
          <Button type="button" onClick={() => setInviting(true)}>
            {t('staff.team.invite')}
          </Button>
          {business ? (
            <Button type="button" variant="secondary" onClick={() => setAddingPro(true)}>
              {t('workforce.add_pro')}
            </Button>
          ) : null}
        </div>
      </div>
      <WorkforceTabs />
      {notice ? <p role="status">{notice}</p> : null}
      {error ? (
        <p role="alert">
          {error} <a href="/entrar">{t('staff.login.submit')}</a>
        </p>
      ) : null}
      {inviting ? <InviteForm onClose={() => setInviting(false)} onSent={() => void act(async () => ({ status: 200, data: null }), t('staff.team.invited'))} /> : null}
      {addingPro && business ? (
        <CreateProForm
          businessId={business.business_id}
          branchIds={branches.map((b) => b.branch_id)}
          onClose={() => setAddingPro(false)}
          onCreated={() => void act(async () => ({ status: 200, data: null }), t('workforce.pro_created'))}
        />
      ) : null}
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

      {business ? (
        <section className="kv-stack" aria-label={t('workforce.team_title')}>
          <h2>{t('workforce.team_title')}</h2>
          <ul className="kv-plain kv-stack">
            {pros.map((p) => (
              <li key={p.professional_id} className="kv-device" data-testid="professional-row">
                <div>
                  <strong>{p.display_name}</strong>{' '}
                  <span className="kv-badge" data-status={p.state}>
                    {t(p.state === 'active' ? 'workforce.state_active' : 'workforce.state_ended')}
                  </span>
                  <p className="kv-muted">
                    {t(`workforce.engagement_${p.engagement_kind}`)} · {t(p.has_app_access ? 'workforce.has_app' : 'workforce.no_app')} ·{' '}
                    {t(`workforce.recipient_${p.recipient_state}`)}
                  </p>
                </div>
                {p.state === 'active' ? (
                  <div className="kv-row">
                    {services.length > 0 ? (
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => {
                          setEditingServicesFor(editingServicesFor === p.professional_id ? undefined : p.professional_id);
                          setSelectedServices([]);
                        }}
                      >
                        {t('workforce.save_services')}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() =>
                        void act(
                          () => endEngagement(p.professional_id, { end_date: new Date().toISOString().slice(0, 10), end_immediately: true }),
                          t('workforce.engagement_ended'),
                        )
                      }
                    >
                      {t('workforce.end_engagement')}
                    </Button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>

          {editingServicesFor ? (
            <form
              className="kv-panel kv-stack"
              onSubmit={async (e) => {
                e.preventDefault();
                await act(
                  () =>
                    setProfessionalServices(editingServicesFor, {
                      items: selectedServices.map((id) => ({ item_kind: 'service' as const, item_id: id })),
                    }),
                  t('workforce.services_saved'),
                );
                setEditingServicesFor(undefined);
              }}
            >
              <h3>{t('workforce.services_legend')}</h3>
              {services.map((s) => (
                <label key={s.service_id} className="kv-row">
                  <input
                    type="checkbox"
                    checked={selectedServices.includes(s.service_id)}
                    onChange={(e) =>
                      setSelectedServices((prev) => (e.target.checked ? [...prev, s.service_id] : prev.filter((id) => id !== s.service_id)))
                    }
                  />
                  <span>{s.name}</span>
                </label>
              ))}
              <Button type="submit">{t('workforce.save_services')}</Button>
            </form>
          ) : null}
        </section>
      ) : null}
    </section>
  );
}

function CreateProForm({
  businessId,
  branchIds,
  onClose,
  onCreated,
}: {
  readonly businessId: string;
  readonly branchIds: readonly string[];
  readonly onClose: () => void;
  readonly onCreated: () => void;
}) {
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [kind, setKind] = useState<EngagementKind>('commissioned');
  const [startDate, setStartDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [specialties, setSpecialties] = useState('');
  const [council, setCouncil] = useState('');
  const [regNumber, setRegNumber] = useState('');
  const [regUf, setRegUf] = useState('');
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const r = await createProfessional({
        business_id: businessId,
        display_name: displayName.trim(),
        ...(email.trim() ? { email: email.trim() } : {}),
        ...(branchIds.length ? { branch_ids: [...branchIds] } : {}),
        engagement_kind: kind,
        start_date: startDate,
        specialties: specialties.split(',').map((s) => s.trim()).filter(Boolean),
        ...(council.trim() ? { council: council.trim() } : {}),
        ...(regNumber.trim() ? { registration_number: regNumber.trim() } : {}),
        ...(regUf.trim() ? { registration_uf: regUf.trim().toUpperCase() } : {}),
      });
      if (r.status !== 201) return setError(problemDetail(r.data, t('business.error')));
      onCreated();
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="kv-panel kv-stack" onSubmit={submit} aria-label={t('workforce.add_pro')} noValidate>
      <h2>{t('workforce.add_pro')}</h2>
      <Field label={t('workforce.display_name')} name="pro_display_name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
      <Field label={t('workforce.email_optional')} name="pro_email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      <div className="kv-row">
        <label className="kv-field">
          <span>{t('workforce.engagement_kind')}</span>
          <select className="kv-select" value={kind} onChange={(e) => setKind(e.target.value as EngagementKind)}>
            {ENGAGEMENTS.map((k) => (
              <option key={k} value={k}>
                {t(`workforce.engagement_${k}`)}
              </option>
            ))}
          </select>
        </label>
        <Field label={t('workforce.start_date')} name="pro_start_date" type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
      </div>
      <Field label={t('workforce.specialties')} name="pro_specialties" value={specialties} onChange={(e) => setSpecialties(e.target.value)} />
      <div className="kv-row">
        <Field label={t('workforce.council')} name="pro_council" value={council} onChange={(e) => setCouncil(e.target.value)} />
        <Field label={t('workforce.registration_number')} name="pro_reg_num" value={regNumber} onChange={(e) => setRegNumber(e.target.value)} />
        <Field label={t('workforce.registration_uf')} name="pro_reg_uf" maxLength={2} value={regUf} onChange={(e) => setRegUf(e.target.value)} />
      </div>
      {error ? <p role="alert">{error}</p> : null}
      <div className="kv-row">
        <Button type="submit" loading={busy} disabled={busy || !displayName.trim()}>
          {t('workforce.save_pro')}
        </Button>
        <Button type="button" variant="secondary" onClick={onClose}>
          {t('workforce.cancel')}
        </Button>
      </div>
    </form>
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
