import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { t } from '@koovela/i18n';
import {
  runOpsAction,
  useListMigrationFailures,
  useListMigrationRuns,
  useListTenantsForOps,
  type MigrationRun,
  type RunOpsActionBody,
  type RunOpsActionBodyAction,
  type Tenant,
  type TenantState,
} from '@koovela/sdk/tenancy-admin';
import { Button, Chip, Field } from '@koovela/ui-web';
import check from './assets/check.svg';
import clock from './assets/clock.svg';
import layers from './assets/layers.svg';
import './schemas.css';

/**
 * G03 · Provisionamento e migração de schema (spec 002, T073; REQ-TEN-050/051; Figma 17:686).
 * Lista de tenants com estado, versão por domínio e falhas; andamento da execução (a cada 5 s);
 * detalhe de falha sem dado de negócio; ações com justificativa e confirmação (registradas em
 * ops_action_log pelo core). O acesso passa pelo Cloudflare Access (cookie: credentials include).
 */
const request = { credentials: 'include' } as const;
const REFRESH_MS = 5_000;
const STATES: TenantState[] = ['active', 'migration_pending', 'suspended', 'provisioning', 'provisioning_failed', 'archived'];
const TONE: Record<TenantState, 'success' | 'warning' | 'error' | 'neutral'> = {
  active: 'success',
  migration_pending: 'warning',
  provisioning: 'warning',
  suspended: 'error',
  provisioning_failed: 'error',
  archived: 'neutral',
};

export function meta() {
  return [{ title: `${t('nav.admin.schemas')} · Koovela` }];
}

const targetText = (target: Record<string, number> | undefined) =>
  Object.entries(target ?? {}).map(([d, v]) => `${d}@${v}`).join(', ') || t('schemas.no_domains');
/** Nome físico do schema do tenant (data-model.md `tenant.schema_name`). */
const schemaName = (tenantId: string) => `t_${tenantId.replaceAll('-', '')}`;
const DONE_STEPS = ['schema', 'baselines', 'grants'] as const;
const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : t('schemas.never'));

interface PendingAction {
  readonly action: RunOpsActionBodyAction;
  readonly tenantId?: string;
  readonly runId?: string;
}

function StatusBadge({ state }: { readonly state: TenantState }) {
  return (
    <span className="kv-badge" data-tone={TONE[state]} data-state={state}>
      {t(`schemas.state.${state}`)}
    </span>
  );
}

function RunCard({ run, onAction }: { readonly run: MigrationRun | undefined; readonly onAction: (a: PendingAction) => void }) {
  const failures = useListMigrationFailures(run?.run_id ?? '', { query: { enabled: Boolean(run?.run_id), refetchInterval: REFRESH_MS }, request });
  if (!run) {
    return (
      <section className="g03-run" aria-labelledby="g03-run-title">
        <h2 id="g03-run-title" className="g03-run-title">
          <img src={layers} alt="" width={20} height={20} />
          {t('schemas.run_none')}
        </h2>
      </section>
    );
  }
  const done = run.succeeded + run.failed;
  const total = done + run.pending;
  const running = run.status === 'running';
  const items = failures.data?.status === 200 ? (failures.data.data.items ?? []) : [];
  const kind = t(`schemas.kind.${run.kind}`);
  return (
    <section className="g03-run" aria-labelledby="g03-run-title" data-run-status={run.status}>
      <div className="g03-run-head">
        <h2 id="g03-run-title" className="g03-run-title">
          <img src={layers} alt="" width={20} height={20} />
          {running
            ? t('schemas.run_running', { kind, target: targetText(run.target) })
            : t('schemas.run_last', { kind, target: targetText(run.target), status: t(`schemas.run_status.${run.status}`) })}
        </h2>
        {!running && run.failed > 0 ? (
          <Button variant="secondary" onClick={() => onAction({ action: 'reprocess', runId: run.run_id })}>
            {t('schemas.reprocess_button')}
          </Button>
        ) : null}
        {!running && run.kind === 'apply' ? (
          <Button variant="secondary" onClick={() => onAction({ action: 'rollback', runId: run.run_id })}>
            {t('schemas.rollback_button')}
          </Button>
        ) : null}
      </div>
      <div className="g03-progress" role="progressbar" aria-label={t('schemas.run_progress')} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done}>
        <div className="g03-progress-bar" style={{ inlineSize: `${total === 0 ? 100 : (done / total) * 100}%` }} />
      </div>
      <dl className="g03-run-stats">
        <div>
          <dt>{t('schemas.run_applied')}</dt>
          <dd>{t('schemas.run_applied_value', { done: run.succeeded, total })}</dd>
        </div>
        <div>
          <dt>{t('schemas.run_failed')}</dt>
          <dd>{run.failed}</dd>
        </div>
        <div>
          <dt>{t('schemas.run_canary')}</dt>
          <dd>{run.canary_size ?? 0}</dd>
        </div>
        <div>
          <dt>{t('schemas.run_eta')}</dt>
          <dd>{running && run.eta_seconds != null ? t('schemas.run_eta_value', { minutes: Math.max(1, Math.ceil(run.eta_seconds / 60)) }) : t('schemas.run_eta_none')}</dd>
        </div>
        <div>
          <dt>{t('schemas.run_reversible')}</dt>
          <dd>{t('schemas.run_reversible_value')}</dd>
        </div>
      </dl>
      {run.failed > 0 ? (
        <details className="g03-failures">
          <summary>{t('schemas.failures_title')}</summary>
          {items.length === 0 ? (
            <p>{t('schemas.failures_empty')}</p>
          ) : (
            <ul>
              {items.map((f) => (
                <li key={`${f.tenant_id}:${f.domain}`}>
                  <code>{f.tenant_id}</code> · {f.domain}@{f.version} · <strong>{f.error_code}</strong>
                  {f.error_detail ? <span className="g03-detail"> · {f.error_detail}</span> : null}
                </li>
              ))}
            </ul>
          )}
        </details>
      ) : null}
    </section>
  );
}

function ActionDialog({ pending, onClose }: { readonly pending: PendingAction | undefined; readonly onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [justification, setJustification] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [key, setKey] = useState('');
  const client = useQueryClient();
  const mutation = useMutation({
    mutationFn: (body: RunOpsActionBody) => runOpsAction(body, { ...request, headers: { 'Idempotency-Key': key } }),
    onSuccess: () => client.invalidateQueries(),
  });

  useEffect(() => {
    if (pending) {
      setJustification('');
      setTenantId(pending.tenantId ?? '');
      setConfirmed(false);
      setKey(crypto.randomUUID());
      mutation.reset();
      ref.current?.showModal();
    } else ref.current?.close();
  }, [pending]);

  if (!pending) return <dialog ref={ref} aria-labelledby={titleId} className="g03-dialog" />;
  const needsTenant = pending.action === 'provision';
  const valid = justification.trim().length >= 10 && justification.trim().length <= 500 && confirmed && (!needsTenant || tenantId.length > 0);
  const result = mutation.data;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    mutation.mutate({
      action: pending.action,
      justification: justification.trim(),
      ...(pending.runId ? { run_id: pending.runId } : {}),
      ...(pending.tenantId || needsTenant ? { tenant_id: pending.tenantId ?? tenantId } : {}),
    });
  };
  return (
    <dialog ref={ref} aria-labelledby={titleId} className="g03-dialog" onClose={onClose}>
      <form method="dialog" onSubmit={submit}>
        <h2 id={titleId}>{t('schemas.dialog_title', { action: t(`schemas.action.${pending.action}`) })}</h2>
        {pending.tenantId || pending.runId ? <p>{t('schemas.dialog_target', { target: pending.tenantId ?? pending.runId })}</p> : null}
        {needsTenant ? <Field label={t('schemas.dialog_tenant_id')} value={tenantId} onChange={(e) => setTenantId(e.target.value)} required /> : null}
        <div className="kv-field">
          <label htmlFor={`${titleId}-j`}>{t('schemas.dialog_justification')}</label>
          <textarea id={`${titleId}-j`} value={justification} onChange={(e) => setJustification(e.target.value)} minLength={10} maxLength={500} rows={3} required />
        </div>
        <label className="g03-confirm">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          {t('schemas.dialog_confirm')}
        </label>
        {result ? (
          <p role="status" className="g03-result" data-ok={result.status === 202}>
            {result.status === 202
              ? t('schemas.dialog_done', { status: (result.data as { status: string }).status })
              : t('schemas.dialog_failed', { title: (result.data as { title?: string } | undefined)?.title ?? result.status })}
          </p>
        ) : null}
        <div className="g03-dialog-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('schemas.dialog_cancel')}
          </Button>
          <Button type="submit" disabled={!valid || mutation.isPending || result?.status === 202} loading={mutation.isPending}>
            {t('schemas.dialog_submit')}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

export default function SchemasScreen() {
  const [state, setState] = useState<TenantState | undefined>();
  const [domain, setDomain] = useState('');
  const [versionBelow, setVersionBelow] = useState('');
  const [pending, setPending] = useState<PendingAction>();
  const versionFilter = domain && Number(versionBelow) > 0 ? { domain, version_below: Number(versionBelow) } : {};
  const tenants = useListTenantsForOps({ limit: 200, ...(state ? { state } : {}), ...versionFilter }, { query: { refetchInterval: REFRESH_MS }, request });
  const runs = useListMigrationRuns({ query: { refetchInterval: REFRESH_MS }, request });
  const items: Tenant[] = tenants.data?.status === 200 ? tenants.data.data.items : [];
  const run = runs.data?.status === 200 ? runs.data.data.items?.[0] : undefined;
  const failed = tenants.isError || runs.isError || (tenants.data && tenants.data.status !== 200);

  return (
    <div className="g03" data-screen-code="G03">
      <div className="g03-head">
        <div>
          <h1>{t('schemas.title')}</h1>
          <p className="g03-sub">{t('schemas.subtitle', { count: items.length })}</p>
        </div>
        <Button variant="secondary" onClick={() => setPending({ action: 'provision' })}>
          {t('schemas.provision_button')}
        </Button>
      </div>

      {failed ? (
        <p role="alert" className="g03-error">
          {t('schemas.error')}
        </p>
      ) : null}

      <RunCard run={run} onAction={setPending} />

      <div className="g03-body">
        <section className="g03-table-card" aria-labelledby="g03-list">
          <h2 id="g03-list" className="kv-visually-hidden">
            {t('schemas.title')}
          </h2>
          <div className="g03-filters" role="group" aria-label={t('schemas.filters_label')}>
            <Chip label={t('schemas.filter_all')} selected={!state} onClick={() => setState(undefined)} />
            {STATES.map((s) => (
              <Chip key={s} label={t(`schemas.state.${s}`)} selected={state === s} onClick={() => setState(s)} />
            ))}
            <Field label={t('schemas.filter_domain')} value={domain} onChange={(e) => setDomain(e.target.value.trim())} />
            <Field label={t('schemas.filter_version_below')} type="number" min={1} value={versionBelow} onChange={(e) => setVersionBelow(e.target.value)} />
          </div>
          <table className="g03-table">
            <thead>
              <tr>
                <th scope="col">{t('schemas.col_schema')}</th>
                <th scope="col">{t('schemas.col_versions')}</th>
                <th scope="col">{t('schemas.col_last')}</th>
                <th scope="col">{t('schemas.col_failures')}</th>
                <th scope="col">{t('schemas.col_status')}</th>
                <th scope="col">{t('schemas.col_actions')}</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr>
                  <td colSpan={6}>{t('schemas.empty')}</td>
                </tr>
              ) : (
                items.map((tenant) => (
                  <tr key={tenant.tenant_id} data-tenant-id={tenant.tenant_id}>
                    <th scope="row">{schemaName(tenant.tenant_id)}</th>
                    <td>{targetText(tenant.domain_versions)}</td>
                    <td>{when(tenant.last_migrated_at)}</td>
                    <td>{tenant.pending_failures ?? 0}</td>
                    <td>
                      <StatusBadge state={tenant.state} />
                    </td>
                    <td className="g03-row-actions">
                      {tenant.state === 'active' || tenant.state === 'migration_pending' ? (
                        <Button variant="secondary" onClick={() => setPending({ action: 'suspend', tenantId: tenant.tenant_id })}>
                          {t('schemas.action.suspend')}
                        </Button>
                      ) : null}
                      {tenant.state === 'suspended' ? (
                        <>
                          <Button variant="secondary" onClick={() => setPending({ action: 'reactivate', tenantId: tenant.tenant_id })}>
                            {t('schemas.action.reactivate')}
                          </Button>
                          <Button variant="secondary" onClick={() => setPending({ action: 'archive', tenantId: tenant.tenant_id })}>
                            {t('schemas.action.archive')}
                          </Button>
                        </>
                      ) : null}
                      {tenant.state === 'provisioning_failed' ? (
                        <Button variant="secondary" onClick={() => setPending({ action: 'provision', tenantId: tenant.tenant_id })}>
                          {t('schemas.action.provision')}
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>

        <aside className="g03-provision-card" aria-labelledby="g03-provision">
          <h2 id="g03-provision">{t('schemas.provision_card_title')}</h2>
          <ul>
            {DONE_STEPS.map((s) => (
              <li key={s}>
                <img src={check} alt="" width={18} height={18} />
                {t(`schemas.provision_step_${s}`)}
              </li>
            ))}
            <li>
              <img src={clock} alt="" width={18} height={18} />
              {t('schemas.provision_step_verify')}
            </li>
          </ul>
          <p className="g03-target">{t('schemas.provision_target')}</p>
        </aside>
      </div>

      <ActionDialog pending={pending} onClose={() => setPending(undefined)} />
    </div>
  );
}
