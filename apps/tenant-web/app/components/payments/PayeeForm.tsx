import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { t } from '@koovela/i18n';
import { changeBankAccount, listPayees, registerPayee, type PayeeItem } from '@koovela/sdk/payments';
import { Alert, Button, Field } from '@koovela/ui-web';
import { problemDetail } from '../../business.ts';

type HolderKind = 'pf' | 'pj';
type AccountType = 'checking' | 'savings';

export interface PayeeFormProps {
  readonly level: 'business' | 'professional';
  /** Negócio ou colaborador dono do recebedor: `undefined` enquanto carrega, `null` quando não foi possível obter. */
  readonly ownerRef: string | null | undefined;
  readonly defaultHolderKind: HolderKind;
  readonly defaultHolderName?: string | undefined;
}

/**
 * Cadastro, situação e troca de conta do recebedor (spec 012 US1, T019/T080; REQ-PAG-010/012), comum a
 * O05 (estabelecimento) e KD7 (colaborador). Só mostra sucesso depois da resposta da API.
 */
export function PayeeForm({ level, ownerRef, defaultHolderKind, defaultHolderName }: PayeeFormProps) {
  const [payee, setPayee] = useState<PayeeItem | null>();
  const [holderKind, setHolderKind] = useState<HolderKind>(defaultHolderKind);
  const [holderName, setHolderName] = useState('');
  const [holderDocument, setHolderDocument] = useState('');
  const [bankCode, setBankCode] = useState('');
  const [branch, setBranch] = useState('');
  const [account, setAccount] = useState('');
  const [accountDigit, setAccountDigit] = useState('');
  const [accountType, setAccountType] = useState<AccountType>('checking');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    if (ownerRef === undefined) return;
    const res = ownerRef ? await listPayees().catch(() => undefined) : undefined;
    if (res?.status !== 200 || !Array.isArray(res.data?.items)) {
      setError(t('payments.payee.load_error'));
      return;
    }
    setPayee(res.data.items.find((p) => p.level === level && p.owner_ref === ownerRef) ?? null);
  }, [level, ownerRef]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (defaultHolderName) setHolderName((prev) => prev || defaultHolderName);
  }, [defaultHolderName]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setNotice(undefined);
    setError(undefined);

    const bankMissing = bankCode.trim().length < 3 || !branch.trim() || !account.trim();
    const holderMissing = !payee && (holderName.trim().length < 2 || holderDocument.trim().length < 11);
    if (bankMissing || holderMissing) return setError(t('payments.payee.validation_required'));
    // Sem saber se já há recebedor, não cadastra: evitaria a troca de conta com reautenticação (REQ-PAG-012).
    if (!ownerRef || payee === undefined) return setError(t('payments.payee.load_error'));

    const bankAccount = {
      bank_code: bankCode.trim(),
      branch: branch.trim(),
      account: account.trim(),
      ...(accountDigit.trim() ? { account_digit: accountDigit.trim() } : {}),
      type: accountType,
    };
    setBusy(true);
    try {
      const res = payee
        ? await changeBankAccount(payee.id, { bank_account: bankAccount })
        : await registerPayee({
            level,
            owner_ref: ownerRef,
            holder_kind: holderKind,
            holder_name: holderName.trim(),
            holder_document: holderDocument.trim(),
            bank_account: bankAccount,
          });
      if (res.status === 200 || res.status === 201) {
        setNotice(t(payee ? 'payments.payee.bank_changed_ok' : 'payments.payee.registered_ok'));
        await load();
        return;
      }
      const code = (res.data as { code?: string } | undefined)?.code;
      setError(
        code === 'identity.step_up_required'
          ? t('payments.payee.step_up_required')
          : problemDetail(res.data, t('payments.payee.error_generic')),
      );
    } catch {
      setError(t('payments.payee.error_generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="kv-stack" onSubmit={(e) => void submit(e)} noValidate>
      {payee ? (
        <div className="kv-stack">
          <p>
            {t('payments.payee.current_status')}:{' '}
            <strong data-testid="payee-state">{t(`payments.payee.states.${payee.state}`)}</strong>
          </p>
          {payee.reject_reason ? (
            <p data-testid="payee-reject-reason">
              {t('payments.payee.reject_reason', { reason: payee.reject_reason })}
            </p>
          ) : null}
          <h2>{t('payments.payee.change_section_title')}</h2>
          <p className="kv-muted">{t('payments.payee.change_notice')}</p>
        </div>
      ) : null}

      <div className="kv-form-fields">
        {payee ? null : (
          <>
            <label className="kv-field">
              <span>{t('payments.payee.holder_kind_label')}</span>
              <select value={holderKind} onChange={(e) => setHolderKind(e.target.value as HolderKind)}>
                <option value="pj">{t('payments.payee.holder_kind_pj')}</option>
                <option value="pf">{t('payments.payee.holder_kind_pf')}</option>
              </select>
            </label>
            <Field
              label={t('payments.payee.holder_name_label')}
              name="holder_name"
              value={holderName}
              onChange={(e) => setHolderName(e.target.value)}
            />
            <Field
              label={t('payments.payee.holder_document_label')}
              name="holder_document"
              value={holderDocument}
              onChange={(e) => setHolderDocument(e.target.value)}
            />
          </>
        )}
        <Field
          label={t('payments.payee.bank_code_label')}
          name="bank_code"
          inputMode="numeric"
          value={bankCode}
          onChange={(e) => setBankCode(e.target.value)}
        />
        <Field
          label={t('payments.payee.branch_label')}
          name="branch"
          value={branch}
          onChange={(e) => setBranch(e.target.value)}
        />
        <Field
          label={t('payments.payee.account_label')}
          name="account"
          value={account}
          onChange={(e) => setAccount(e.target.value)}
        />
        <Field
          label={t('payments.payee.account_digit_label')}
          name="account_digit"
          value={accountDigit}
          onChange={(e) => setAccountDigit(e.target.value)}
        />
        <label className="kv-field">
          <span>{t('payments.payee.account_type_label')}</span>
          <select value={accountType} onChange={(e) => setAccountType(e.target.value as AccountType)}>
            <option value="checking">{t('payments.payee.account_type_checking')}</option>
            <option value="savings">{t('payments.payee.account_type_savings')}</option>
          </select>
        </label>
      </div>

      <div className="kv-form-actions">
        <Button type="submit" disabled={busy}>
          {busy
            ? t('payments.payee.submitting')
            : t(payee ? 'payments.payee.submit_change' : 'payments.payee.submit_register')}
        </Button>
      </div>
      {error ? <Alert tone="error" title={error} /> : null}
      {notice ? <p role="status">{notice}</p> : null}
    </form>
  );
}
