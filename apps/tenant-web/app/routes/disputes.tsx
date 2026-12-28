import { useCallback, useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { decideDispute, listDisputes, type DisputeItem } from '@koovela/sdk/policy';
import { Alert, Button, EmptyState, Field, Skeleton } from '@koovela/ui-web';
import { SettingsTabs } from '../components/SettingsTabs.tsx';
import { problemDetail, useCurrentBusiness } from '../business.ts';

/**
 * P37 · Contestações de multa — fila da filial (Figma 136:7729; spec 010 US5; REQ-POL-031/032).
 * Recusar exige resposta ao cliente; aceitar reverte a multa e o contador. Contestações sem decisão
 * em 7 dias são aceitas automaticamente pela tarefa agendada do domínio.
 */
export const meta = () => [{ title: `${t('business.disputes.title')} · Koovela` }];

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('pt-BR');

const stateLabel = (state: DisputeItem['state']) => {
  if (state === 'open') return t('business.disputes.state_open');
  if (state === 'accepted') return t('business.disputes.state_accepted');
  if (state === 'rejected') return t('business.disputes.state_rejected');
  return t('business.disputes.state_auto_accepted');
};

export default function DisputesPage() {
  const { branches } = useCurrentBusiness();
  const [branchId, setBranchId] = useState('');
  const [items, setItems] = useState<DisputeItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [responseText, setResponseText] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!branchId && branches[0]?.branch_id) setBranchId(branches[0].branch_id);
  }, [branches, branchId]);

  const load = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const r = await listDisputes(branchId ? { branch_id: branchId } : {});
      if (r.status === 200) {
        setItems(r.data.items);
      } else {
        setErrorMsg(problemDetail(r.data, t('business.disputes.error_load')));
        setItems([]);
      }
    } catch {
      setErrorMsg(t('business.disputes.error_load'));
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [branchId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function accept(id: string) {
    setBusyId(id);
    setErrorMsg(null);
    setNotice(null);
    try {
      const r = await decideDispute(id, { decision: 'accept', response: '' });
      if (r.status === 200) {
        setNotice(t('business.disputes.accepted_msg'));
        await load();
      } else {
        setErrorMsg(problemDetail(r.data, t('business.disputes.error_decide')));
      }
    } catch {
      setErrorMsg(t('business.disputes.error_decide'));
    } finally {
      setBusyId(null);
    }
  }

  async function confirmReject(id: string) {
    const trimmed = responseText.trim();
    if (!trimmed) {
      setErrorMsg(t('business.disputes.response_required'));
      return;
    }
    setBusyId(id);
    setErrorMsg(null);
    setNotice(null);
    try {
      const r = await decideDispute(id, { decision: 'reject', response: trimmed });
      if (r.status === 200) {
        setRejectingId(null);
        setResponseText('');
        setNotice(t('business.disputes.rejected_msg'));
        await load();
      } else {
        setErrorMsg(problemDetail(r.data, t('business.disputes.error_decide')));
      }
    } catch {
      setErrorMsg(t('business.disputes.error_decide'));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="kv-stack" data-screen-code="P37">
      <SettingsTabs />
      <div className="kv-panel kv-stack">
        <div className="kv-stack">
          <h1>{t('business.disputes.title')}</h1>
          <p className="kv-muted">{t('business.disputes.subtitle')}</p>
        </div>

        {notice ? <Alert tone="success" title={notice} /> : null}
        {errorMsg ? <Alert tone="error" title={errorMsg} /> : null}

        {loading ? (
          <div className="kv-stack" aria-busy="true">
            <Skeleton />
            <Skeleton />
            <Skeleton />
          </div>
        ) : !items || items.length === 0 ? (
          <EmptyState title={t('business.disputes.empty_title')}>{t('business.disputes.empty_body')}</EmptyState>
        ) : (
          <div className="kv-panel kv-stack" data-testid="disputes-table">
            <table className="kv-table">
              <thead>
                <tr>
                  <th>{t('business.disputes.col_item')}</th>
                  <th>{t('business.disputes.col_state')}</th>
                  <th>{t('business.disputes.col_due')}</th>
                  <th>{t('business.disputes.col_kind')}</th>
                  <th>{t('business.disputes.col_action')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((d) => (
                  <tr key={d.dispute_id} data-testid={`dispute-row-${d.dispute_id}`}>
                    <td>{d.text}</td>
                    <td>{stateLabel(d.state)}</td>
                    <td>{t('business.disputes.due_date', { date: fmtDate(d.due_at) })}</td>
                    <td>{d.kind === 'fee' ? t('business.disputes.kind_fee') : t('business.disputes.kind_not_served')}</td>
                    <td>
                      {d.state === 'open' ? (
                        rejectingId === d.dispute_id ? (
                          <div className="kv-stack">
                            <Field
                              label={t('business.disputes.response_label')}
                              type="text"
                              maxLength={500}
                              value={responseText}
                              onChange={(e) => setResponseText(e.target.value)}
                              data-testid="dispute-reject-input"
                            />
                            <div className="kv-row">
                              <Button
                                type="button"
                                variant="primary"
                                disabled={busyId === d.dispute_id}
                                onClick={() => void confirmReject(d.dispute_id)}
                              >
                                {t('business.disputes.confirm_reject')}
                              </Button>
                              <Button
                                type="button"
                                variant="secondary"
                                onClick={() => {
                                  setRejectingId(null);
                                  setResponseText('');
                                }}
                              >
                                {t('business.disputes.cancel')}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="kv-row">
                            <Button
                              type="button"
                              variant="primary"
                              disabled={busyId === d.dispute_id}
                              onClick={() => void accept(d.dispute_id)}
                            >
                              {t('business.disputes.accept')}
                            </Button>
                            <Button
                              type="button"
                              variant="secondary"
                              disabled={busyId === d.dispute_id}
                              onClick={() => {
                                setRejectingId(d.dispute_id);
                                setResponseText('');
                              }}
                            >
                              {t('business.disputes.reject')}
                            </Button>
                          </div>
                        )
                      ) : (
                        <span className="kv-muted">{d.response ?? '—'}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="kv-muted">{t('business.disputes.help')}</p>
      </div>
    </section>
  );
}
