import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { listTeam, updateTeamMember, type ListTeam200, type UpdateTeamMemberBodyGrantsItem } from '@koovela/sdk/identity';
import { Alert, Switch } from '@koovela/ui-web';
import { problemDetail } from '../../business.ts';
import { needsStepUp, StepUp } from '../StepUp.tsx';

const READ_NOTES = 'manager.care_note.read';
type Member = ListTeam200['members'][number];

/** "Liberar para gerentes" (P26, REQ-ANO-030; Figma 214:11453): o Proprietário decide, gerente por gerente. */
export function ManagerReadGrants() {
  const [managers, setManagers] = useState<readonly Member[]>([]);
  const [pending, setPending] = useState<{ member: Member; on: boolean }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    const r = await listTeam().catch(() => undefined);
    if (r?.status === 200) setManagers(r.data.members.filter((m) => m.role === 'manager'));
    else setError(problemDetail(r?.data, t('care.settings.managers_error')));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function change(member: Member, on: boolean) {
    setBusy(true);
    setError(undefined);
    // As outras liberações do gerente ficam como estão.
    const grants = [...member.grants.filter((g) => g !== READ_NOTES), ...(on ? [READ_NOTES] : [])] as UpdateTeamMemberBodyGrantsItem[];
    const r = await updateTeamMember(member.membership_id, { grants }).catch(() => undefined);
    setBusy(false);
    if (r && needsStepUp(r)) return setPending({ member, on });
    setPending(undefined);
    if (r?.status === 200) await load();
    else setError(problemDetail(r?.data, t('care.settings.managers_error')));
  }

  return (
    <div className="kv-stack">
      <strong>{t('care.settings.managers_title')}</strong>
      {managers.length === 0 && !error ? <p className="kv-muted">{t('care.settings.managers_empty')}</p> : null}
      {managers.map((m) => (
        <div key={m.membership_id} className="kv-row">
          <span>{m.display_name}</span>
          <Switch checked={m.grants.includes(READ_NOTES)} disabled={busy} label={t('care.settings.manager_switch', { name: m.display_name })} onCheckedChange={(on) => void change(m, on)} />
        </div>
      ))}
      {pending ? <StepUp onConfirmed={() => change(pending.member, pending.on)} /> : null}
      {error ? <Alert tone="error" title={error} /> : null}
    </div>
  );
}
