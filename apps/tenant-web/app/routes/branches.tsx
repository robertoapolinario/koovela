import { useState } from 'react';
import { t } from '@koovela/i18n';
import { Button, Field } from '@koovela/ui-web';
import { changeBranchState, cloneBranch, createBranch, updateBranch } from '@koovela/sdk/business';
import { SettingsTabs } from '../components/SettingsTabs.tsx';
import { BranchAddressFields, buildBranchAddressPayload, EMPTY_BRANCH_ADDRESS, isManualGeocodeError } from '../components/BranchAddressFields.tsx';
import { problemDetail, useCurrentBusiness, type BranchSummary } from '../business.ts';

/**
 * P25 · Filiais: criar e clonar (Figma 15:3078; spec 005 US2, T034; REQ-NEG-020..023): lista com estado,
 * nova filial, clonar (nasce em rascunho com horário, exceções futuras e exibição; sem endereço, telefone
 * nem equipe; catálogo pela 006), ativar, pausar e encerrar. A comissão (007) é do negócio.
 */
export const meta = () => [{ title: `${t('business.branches.title')} · Koovela` }];

const COPIES = ['hours', 'exceptions', 'display', 'catalog'] as const;
const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('');

export default function Branches() {
  const { business, branches, reload } = useCurrentBusiness();
  const [cloning, setCloning] = useState<BranchSummary | null>(null);
  const [creating, setCreating] = useState(false);
  const [pendingBranchId, setPendingBranchId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [slug, setSlug] = useState('');
  const [address, setAddress] = useState(EMPTY_BRANCH_ADDRESS);
  const [manualMap, setManualMap] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();
  if (!business)
    return (
      <section data-screen-code="P25">
        <SettingsTabs />
        <p className="kv-muted">{t('business.loading')}</p>
      </section>
    );

  async function run(fn: () => Promise<{ status: number; data: unknown }>, ok: string) {
    setError(undefined);
    const r = await fn();
    if (r.status >= 300) {
      if (isManualGeocodeError(r.data)) setManualMap(true);
      return setError(problemDetail(r.data, t('business.error')));
    }
    setNotice(ok);
    setCloning(null);
    setCreating(false);
    setPendingBranchId(null);
    setName('');
    setPhone('');
    setSlug('');
    setAddress(EMPTY_BRANCH_ADDRESS);
    setManualMap(false);
    await reload();
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const addrPayload = buildBranchAddressPayload(address);
    if (pendingBranchId && addrPayload) {
      await run(() => updateBranch(pendingBranchId, { address: addrPayload } as never), t('business.branches.cloned', { name }));
      return;
    }
    if (cloning) {
      await run(async () => {
        const c = await cloneBranch(cloning.branch_id, { name: name.trim() });
        if (c.status !== 201 || !addrPayload) return c;
        const createdId = (c.data as unknown as { branch_id: string }).branch_id;
        const up = await updateBranch(createdId, { address: addrPayload } as never);
        if (up.status >= 300) {
          setPendingBranchId(createdId);
          await reload();
        }
        return up;
      }, t('business.branches.cloned', { name }));
      return;
    }
    await run(
      () =>
        createBranch({
          business_id: business!.business_id,
          name: name.trim(),
          ...(addrPayload ? { address: addrPayload } : {}),
          ...(phone ? { contact_phone: phone } : {}),
          ...(slug ? { slug } : {}),
        } as never),
      t('business.branches.created', { name }),
    );
  }

  return (
    <section className="kv-stack" data-screen-code="P25">
      <div className="kv-team-head">
        <div>
          <h1>{t('business.settings.title')}</h1>
          <p className="kv-muted">{t('business.branches.count', { count: branches.length })}</p>
        </div>
        <Button type="button" onClick={() => (setCreating(true), setCloning(null), setPendingBranchId(null), setManualMap(false), setAddress(EMPTY_BRANCH_ADDRESS), setError(undefined))}>
          {t('business.branches.new')}
        </Button>
      </div>
      <SettingsTabs />
      <div className="kv-split">
        <ul className="kv-plain kv-stack" aria-label={t('business.branches.title')}>
          {branches.map((b) => (
            <li key={b.branch_id} className="kv-panel kv-branch" data-testid="branch-row">
              <span className="kv-avatar">{initials(b.name)}</span>
              <span className="kv-cell-text">
                <strong>{b.name}</strong>
                <small>{b.address_display ?? t('business.branches.no_address')}</small>
              </span>
              <span className="kv-badge" data-status={b.state === 'active' ? 'confirmed' : 'pending'}>
                {t(`business.branch_state.${b.state}`)}
              </span>
              {b.state !== 'closed' ? (
                <Button type="button" variant="secondary" onClick={() => (setCloning(b), setCreating(false), setPendingBranchId(null), setName(''), setManualMap(false), setAddress(EMPTY_BRANCH_ADDRESS), setError(undefined))}>
                  {t('business.branches.clone')}
                </Button>
              ) : null}
              {b.state === 'draft' || b.state === 'paused' ? (
                <button type="button" className="kv-link-button" onClick={() => void run(() => changeBranchState(b.branch_id, { to_state: 'active' }), t('business.branches.activated', { name: b.name }))}>
                  {t('business.branches.activate')}
                </button>
              ) : null}
              {b.state === 'active' ? (
                <button type="button" className="kv-link-button" onClick={() => void run(() => changeBranchState(b.branch_id, { to_state: 'paused' }), t('business.branches.paused', { name: b.name }))}>
                  {t('business.branches.pause')}
                </button>
              ) : null}
              {b.state === 'active' || b.state === 'paused' ? (
                <button type="button" className="kv-link-button kv-danger" onClick={() => void run(() => changeBranchState(b.branch_id, { to_state: 'closed' }), t('business.branches.closed', { name: b.name }))}>
                  {t('business.branches.close')}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
        {cloning || creating ? (
          <form className="kv-panel kv-stack" onSubmit={submit} aria-label={cloning ? t('business.branches.clone_title', { name: cloning.name }) : t('business.branches.new')}>
            <h2>{cloning ? t('business.branches.clone_title', { name: cloning.name }) : t('business.branches.new')}</h2>
            <Field label={t('business.branches.new_name')} name="name" value={name} onChange={(e) => setName(e.target.value)} />
            <BranchAddressFields value={address} onChange={setAddress} showManualMap={manualMap} />
            {!cloning ? <Field label={t('business.branches.phone')} name="phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /> : null}
            {!cloning ? <Field label={t('business.branches.slug')} name="slug" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} /> : null}
            {cloning ? (
              <div className="kv-stack">
                <strong>{t('business.branches.what_copies')}</strong>
                <ul className="kv-plain">
                  {COPIES.map((k) => (
                    <li key={k}>{t(`business.branches.copies_${k}`)}</li>
                  ))}
                </ul>
                <p className="kv-info">{t('business.branches.not_copied')}</p>
              </div>
            ) : null}
            <Button type="submit" disabled={!name.trim()}>
              {cloning ? t('business.branches.clone_submit') : t('business.branches.create_submit')}
            </Button>
          </form>
        ) : null}
      </div>
      {notice ? <p role="status">{notice}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
