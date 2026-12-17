/* eslint-disable i18next/no-literal-string */
import { useState } from 'react';
import { Button, Field } from '@koovela/ui-web';

/**
 * Configuração versionada de taxas da Koovela com aprovação dupla (Spec 012 T013, REQ-PAG-044).
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (Gestão — configuração de taxas de pagamento).
 */
export function meta() {
  return [{ title: 'Taxas de pagamento · Back-office Koovela' }];
}

export default function PaymentsFeeConfigPage() {
  const [takeRateBps, setTakeRateBps] = useState(0);
  const [bookingFeeCents, setBookingFeeCents] = useState(0);
  const [idleFeeBps, setIdleFeeBps] = useState(0);
  const [saved, setSaved] = useState(false);

  return (
    <section className="kv-form-page" data-screen-code="G26">
      <h1>Configuração de taxas de pagamento (T013)</h1>
      <h2>Nova versão de taxas (aprovação dupla)</h2>
      <div className="kv-form-fields">
        <Field
          label="Take rate (bps)"
          type="number"
          min={0}
          max={5000}
          value={String(takeRateBps)}
          onChange={(e) => setTakeRateBps(Number(e.target.value))}
        />
        <Field
          label="Taxa por agendamento (centavos)"
          type="number"
          min={0}
          value={String(bookingFeeCents)}
          onChange={(e) => setBookingFeeCents(Number(e.target.value))}
        />
        <Field
          label="Taxa horário ocioso (bps)"
          type="number"
          min={0}
          max={5000}
          value={String(idleFeeBps)}
          onChange={(e) => setIdleFeeBps(Number(e.target.value))}
        />
      </div>
      <div className="kv-form-actions">
        <Button onClick={() => setSaved(true)}>Publicar versão</Button>
        {saved ? <p role="status">Versão registrada para aprovação dupla.</p> : null}
      </div>
    </section>
  );
}
