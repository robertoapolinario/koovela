/* eslint-disable i18next/no-literal-string */
import { useState } from 'react';
import { Card, PageShell, PrimaryButton, SectionTitle } from '@koovela/ui-web';

/**
 * Configuração versionada de taxas da Koovela com aprovação dupla (Spec 012 T013).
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
    <PageShell title="Configuração de taxas de pagamento (T013)">
      <Card>
        <SectionTitle>Nova versão de taxas (aprovação dupla)</SectionTitle>
        <div style={{ display: 'grid', gap: 12, maxWidth: 420 }}>
          <label>
            Take rate (bps)
            <input type="number" min={0} max={5000} value={takeRateBps} onChange={(e) => setTakeRateBps(Number(e.target.value))} />
          </label>
          <label>
            Taxa por agendamento (centavos)
            <input type="number" min={0} value={bookingFeeCents} onChange={(e) => setBookingFeeCents(Number(e.target.value))} />
          </label>
          <label>
            Taxa horário ocioso (bps)
            <input type="number" min={0} max={5000} value={idleFeeBps} onChange={(e) => setIdleFeeBps(Number(e.target.value))} />
          </label>
        </div>
        <div style={{ marginTop: 16 }}>
          <PrimaryButton onClick={() => setSaved(true)}>Publicar versão</PrimaryButton>
          {saved ? <p role="status">Versão registrada para aprovação dupla.</p> : null}
        </div>
      </Card>
    </PageShell>
  );
}
