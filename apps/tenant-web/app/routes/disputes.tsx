/* eslint-disable i18next/no-literal-string */
/**
 * Fila de contestações de multa da filial (Spec 010 US5; tela nova sem código no Figma).
 */
export function meta() {
  return [{ title: 'Contestações · Koovela' }];
}

export default function DisputesPage() {
  return (
    <section className="kv-stack">
      <h1>Fila de contestações</h1>
      <div className="kv-card">
        <h2>Contestações abertas na filial</h2>
        <p>Contestações sem decisão em até 7 dias são aceitas automaticamente.</p>
      </div>
    </section>
  );
}
