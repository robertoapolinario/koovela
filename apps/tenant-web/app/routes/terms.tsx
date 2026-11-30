import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { t } from '@koovela/i18n';
import { AuthCard, Button } from '@koovela/ui-web';
import { acceptTerms, getCurrentTerms } from '@koovela/sdk/business';
import logo from '../assets/logo.png';
import { problemDetail } from '../business.ts';

/**
 * Aceite dos termos de uso e da política de privacidade (spec 005 US6, T065; REQ-NEG-061/062; sem frame,
 * ver docs/design/telas-sem-prototipo-005.md). Versão nova em vigor bloqueia o painel até o aceite; o
 * texto deixa claro que a Koovela intermedeia e não executa o serviço.
 */
export const meta = () => [{ title: `${t('business.terms.title')} · Koovela` }];

type Term = { document_type: 'terms' | 'privacy'; version: string; url: string; sha256: string; accepted: boolean };

export default function Terms() {
  const navigate = useNavigate();
  const [items, setItems] = useState<Term[]>([]);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    void getCurrentTerms().then((r) => r.status === 200 && setItems((r.data as unknown as { items: Term[] }).items));
  }, []);
  const pending = items.filter((i) => !i.accepted);
  async function accept() {
    setBusy(true);
    setError(undefined);
    try {
      for (const i of pending) {
        const r = await acceptTerms({ document_type: i.document_type, version: i.version, document_sha256: i.sha256 });
        if (r.status !== 201) return setError(problemDetail(r.data, t('business.error')));
      }
      void navigate('/', { replace: true });
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthCard code="P-terms" logo={logo} title={t('business.terms.title')} subtitle={t('business.terms.subtitle')}>
      <p>{t('business.terms.intermediary')}</p>
      <ul className="kv-plain kv-stack">
        {items.map((i) => (
          <li key={i.document_type}>
            <a href={i.url} target="_blank" rel="noreferrer">
              {t(`business.terms.doc_${i.document_type}`, { version: i.version })}
            </a>{' '}
            <small className="kv-muted">{i.accepted ? t('business.terms.accepted') : t('business.terms.pending')}</small>
          </li>
        ))}
      </ul>
      {pending.length ? (
        <>
          <label className="kv-check">
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            <span>{t('business.terms.agree')}</span>
          </label>
          {error ? <p role="alert">{error}</p> : null}
          <Button type="button" loading={busy} disabled={!checked || busy} onClick={() => void accept()}>
            {t('business.terms.accept')}
          </Button>
        </>
      ) : (
        <p role="status">{t('business.terms.all_accepted')}</p>
      )}
    </AuthCard>
  );
}
