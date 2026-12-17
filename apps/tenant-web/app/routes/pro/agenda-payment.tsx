/* eslint-disable i18next/no-literal-string */
import { useState } from 'react';
import { Button, Chip, Field } from '@koovela/ui-web';

type OnSiteMethod = 'on_site_cash' | 'on_site_card_terminal' | 'on_site_pix' | 'on_site_other';

const METHOD_LABELS: ReadonlyArray<{ readonly key: OnSiteMethod; readonly label: string }> = [
  { key: 'on_site_cash', label: 'Dinheiro' },
  { key: 'on_site_card_terminal', label: 'Maquininha própria' },
  { key: 'on_site_pix', label: 'Pix direto' },
  { key: 'on_site_other', label: 'Outro' },
];

/**
 * KD8 · Pagamento do atendimento (Figma; Spec 012 US4 T038): Registro rápido de pagamento no local (≤ 15 s, SC-008)
 * e envio de pedido de pagamento do restante ou diferença pelo app.
 */
export function meta() {
  return [{ title: 'Pagamento do atendimento · Koovela' }];
}

export default function ProAgendaPaymentPage() {
  const [method, setMethod] = useState<OnSiteMethod>('on_site_cash');
  const [amountReais, setAmountReais] = useState('100,00');
  const [requestKind, setRequestKind] = useState<'remainder' | 'difference'>('remainder');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  return (
    <main data-screen-code="KD8" style={{ padding: 24, maxWidth: 520 }}>
      <h1>Pagamento no check-out</h1>
      <p>Registre o recebimento no local ou envie pedido pelo app.</p>

      <div role="group" aria-label="Meio de pagamento no local" style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 16 }}>
        {METHOD_LABELS.map((item) => (
          <Chip
            key={item.key}
            label={item.label}
            selected={method === item.key}
            onClick={() => setMethod(item.key)}
          />
        ))}
      </div>

      <div style={{ display: 'grid', gap: 12 }}>
        <Field
          label="Valor (R$)"
          value={amountReais}
          onChange={(e) => setAmountReais(e.target.value)}
        />
      </div>

      <div style={{ display: 'flex', gap: 12, marginTop: 16 }}>
        <Button
          onClick={() =>
            setStatusMessage(
              `Pagamento no local (${METHOD_LABELS.find((m) => m.key === method)?.label}) de R$ ${amountReais} registrado.`,
            )
          }
        >
          Registrar pagamento no local
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            const nextKind = requestKind === 'remainder' ? 'difference' : 'remainder';
            setRequestKind(nextKind);
            setStatusMessage(`Pedido de pagamento (${requestKind === 'remainder' ? 'restante' : 'diferença'}) de R$ ${amountReais} enviado ao cliente.`);
          }}
        >
          Cobrar restante pelo app
        </Button>
      </div>

      {statusMessage ? (
        <p role="status" style={{ marginTop: 12 }}>
          {statusMessage}
        </p>
      ) : null}
    </main>
  );
}
