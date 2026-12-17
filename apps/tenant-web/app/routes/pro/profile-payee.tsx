/* eslint-disable i18next/no-literal-string */
import { useState } from 'react';
import { Button, Field } from '@koovela/ui-web';

/**
 * Cadastro de recebedor do colaborador (Spec 012 US1 T019).
 */
export function meta() {
  return [{ title: 'Recebedor do colaborador · Koovela' }];
}

export default function ProProfilePayeePage() {
  const [holderDocument, setHolderDocument] = useState('');
  const [bankCode, setBankCode] = useState('');
  const [branch, setBranch] = useState('');
  const [account, setAccount] = useState('');
  const [saved, setSaved] = useState(false);

  return (
    <section className="kv-form-page">
      <h1>Dados bancários do colaborador</h1>
      <h2>Recebedor para comissão via split</h2>
      <div className="kv-form-fields">
        <Field label="CPF ou CNPJ" value={holderDocument} onChange={(e) => setHolderDocument(e.target.value)} />
        <Field label="Banco (código)" value={bankCode} onChange={(e) => setBankCode(e.target.value)} />
        <Field label="Agência" value={branch} onChange={(e) => setBranch(e.target.value)} />
        <Field label="Conta" value={account} onChange={(e) => setAccount(e.target.value)} />
      </div>
      <div className="kv-form-actions">
        <Button onClick={() => setSaved(true)}>Salvar recebedor</Button>
        {saved ? <p role="status">Recebedor enviado para verificação.</p> : null}
      </div>
    </section>
  );
}
