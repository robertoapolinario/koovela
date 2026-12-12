/* eslint-disable i18next/no-literal-string */
import { Card, PageShell, SectionTitle } from '@koovela/ui-web';

/**
 * Fila de contestações de multa da filial (Spec 010 US5; tela nova sem código no Figma).
 */
export function meta() {
  return [{ title: 'Contestações · Koovela' }];
}

export default function DisputesPage() {
  return (
    <PageShell title="Fila de contestações">
      <Card>
        <SectionTitle>Contestações abertas na filial</SectionTitle>
        <p>Contestações sem decisão em até 7 dias são aceitas automaticamente.</p>
      </Card>
    </PageShell>
  );
}
