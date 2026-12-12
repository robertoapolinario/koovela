/* eslint-disable i18next/no-literal-string */
import { useState } from 'react';
import { Card, PageShell, PrimaryButton, SectionTitle } from '@koovela/ui-web';

/**
 * P19 · Política de cancelamento e no-show + histórico de versões (Figma P19; Spec 010 US1/US6).
 */
export function meta() {
  return [{ title: 'Política de no-show · Koovela' }];
}

export default function PolicyPage() {
  const [freeCancelHours, setFreeCancelHours] = useState(24);
  const [freeRescheduleHours, setFreeRescheduleHours] = useState(12);
  const [lateCancelPct, setLateCancelPct] = useState(50);
  const [noShowPct, setNoShowPct] = useState(100);
  const [graceMinutes, setGraceMinutes] = useState(15);
  const [saved, setSaved] = useState(false);

  const previewText = `Cancelamento gratuito até ${freeCancelHours}h antes do horário. Remarcação gratuita até ${freeRescheduleHours}h antes. Tolerância de atraso: ${graceMinutes} minutos. Cancelamento tardio: multa de ${lateCancelPct}% (ex.: R$ ${(lateCancelPct).toFixed(2).replace('.', ',')} em R$ 100,00). Não comparecimento: multa de ${noShowPct}% (ex.: R$ ${(noShowPct).toFixed(2).replace('.', ',')} em R$ 100,00).`;

  return (
    <PageShell title="Política de cancelamento e no-show (P19)">
      <Card>
        <SectionTitle>Configuração da política</SectionTitle>
        <div style={{ display: 'grid', gap: 12, maxWidth: 480 }}>
          <label>
            Janela de cancelamento gratuito (horas)
            <input
              type="number"
              min={0}
              max={168}
              value={freeCancelHours}
              onChange={(e) => setFreeCancelHours(Number(e.target.value))}
            />
          </label>
          <label>
            Janela de remarcação gratuita (horas)
            <input
              type="number"
              min={0}
              max={168}
              value={freeRescheduleHours}
              onChange={(e) => setFreeRescheduleHours(Number(e.target.value))}
            />
          </label>
          <label>
            Multa de cancelamento tardio (%)
            <input
              type="number"
              min={0}
              max={100}
              value={lateCancelPct}
              onChange={(e) => setLateCancelPct(Number(e.target.value))}
            />
          </label>
          <label>
            Multa de não comparecimento (%)
            <input
              type="number"
              min={0}
              max={100}
              value={noShowPct}
              onChange={(e) => setNoShowPct(Number(e.target.value))}
            />
          </label>
          <label>
            Tolerância de atraso (minutos)
            <input
              type="number"
              min={5}
              max={60}
              value={graceMinutes}
              onChange={(e) => setGraceMinutes(Number(e.target.value))}
            />
          </label>
        </div>
        <div style={{ marginTop: 16 }}>
          <PrimaryButton onClick={() => setSaved(true)}>Salvar nova versão</PrimaryButton>
          {saved ? <p role="status">Política salva como nova versão.</p> : null}
        </div>
      </Card>

      <Card>
        <SectionTitle>Pré-visualização para o consumidor</SectionTitle>
        <p data-testid="policy-preview-text">{previewText}</p>
      </Card>

      <Card>
        <SectionTitle>Histórico de versões</SectionTitle>
        <p>As versões publicadas ficam congeladas nos agendamentos já criados.</p>
      </Card>
    </PageShell>
  );
}
