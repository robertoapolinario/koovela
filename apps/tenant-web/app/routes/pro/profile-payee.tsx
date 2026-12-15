/* eslint-disable i18next/no-literal-string */
import { useState } from 'react';
import { Card, PageShell, PrimaryButton, SectionTitle } from '@koovela/ui-web';

/**
 * Cadastro de recebedor do colaborador (Spec 012 US1 T019; tela nova sem código no Figma).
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
    <PageShell title="Dados bancários do colaborador">
      <Card>
        <SectionTitle>Recebedor para comissão via split</SectionTitle>
        <div style={{ display: 'grid', gap: 12, maxWidth: 480 }}>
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
          <PrimaryButton onClick={() => setSaved(true)}>Salvar recebedor</PrimaryButton>
          {saved ? <p role="status">Recebedor enviado para verificação.</p> : null}
        </div>
      </Card>
    </PageShell>
  );
}
