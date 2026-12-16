/* eslint-disable i18next/no-literal-string */
import { useState } from 'react';
import { Button, Field } from '@koovela/ui-web';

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
    <main style={{ padding: 24, maxWidth: 480 }}>
      <h1>Recebedor e KYC (O05)</h1>
      <h2>Dados do recebedor</h2>
      <div style={{ display: 'grid', gap: 12 }}>
        <label>
          Tipo de titular
          <select value={holderKind} onChange={(e) => setHolderKind(e.target.value as 'pf' | 'pj')}>
            <option value="pj">Pessoa Jurídica (CNPJ)</option>
            <option value="pf">Pessoa Física (CPF)</option>
          </select>
        </label>
        <Field label="Nome ou Razão Social" value={holderName} onChange={(e) => setHolderName(e.target.value)} />
        <Field label="CPF ou CNPJ" value={holderDocument} onChange={(e) => setHolderDocument(e.target.value)} />
        <Field label="Banco (código)" value={bankCode} onChange={(e) => setBankCode(e.target.value)} />
        <Field label="Agência" value={branch} onChange={(e) => setBranch(e.target.value)} />
        <Field label="Conta" value={account} onChange={(e) => setAccount(e.target.value)} />
      </div>
      <div style={{ marginTop: 16 }}>
        <Button onClick={() => setSubmitted(true)}>Enviar para verificação</Button>
        {submitted ? <p role="status">Recebedor enviado para análise (em análise).</p> : null}
      </div>
    </main>
  );
}
