/* eslint-disable i18next/no-literal-string */
import { useState } from 'react';
import { Card, PageShell, PrimaryButton, SectionTitle } from '@koovela/ui-web';

/**
 * O05 · Recebedor e KYC do estabelecimento (Figma O05; Spec 012 US1 T019).
 */
export function meta() {
  return [{ title: 'Recebedor e KYC · Koovela' }];
}

export default function OnboardingPayeePage() {
  const [holderKind, setHolderKind] = useState<'pf' | 'pj'>('pj');
  const [holderName, setHolderName] = useState('');
  const [holderDocument, setHolderDocument] = useState('');
  const [bankCode, setBankCode] = useState('');
  const [branch, setBranch] = useState('');
  const [account, setAccount] = useState('');
  const [submitted, setSubmitted] = useState(false);

  return (
    <PageShell title="Recebedor e KYC (O05)">
      <Card>
        <SectionTitle>Dados do recebedor</SectionTitle>
        <div style={{ display: 'grid', gap: 12, maxWidth: 480 }}>
          <label>
            Tipo de titular
            <select value={holderKind} onChange={(e) => setHolderKind(e.target.value as 'pf' | 'pj')}>
              <option value="pj">Pessoa Jurídica (CNPJ)</option>
              <option value="pf">Pessoa Física (CPF)</option>
            </select>
          </label>
          <label>
            Nome ou Razão Social
            <input value={holderName} onChange={(e) => setHolderName(e.target.value)} />
          </label>
          <label>
            CPF ou CNPJ
            <input value={holderDocument} onChange={(e) => setHolderDocument(e.target.value)} />
          </label>
          <label>
            Banco (código)
            <input value={bankCode} onChange={(e) => setBankCode(e.target.value)} />
          </label>
          <label>
            Agência
            <input value={branch} onChange={(e) => setBranch(e.target.value)} />
          </label>
          <label>
            Conta
            <input value={account} onChange={(e) => setAccount(e.target.value)} />
          </label>
        </div>
        <div style={{ marginTop: 16 }}>
          <PrimaryButton onClick={() => setSubmitted(true)}>Enviar para verificação</PrimaryButton>
          {submitted ? <p role="status">Recebedor enviado para análise (em análise).</p> : null}
        </div>
      </Card>
    </PageShell>
  );
}
