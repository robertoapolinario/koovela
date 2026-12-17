import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ProAgendaPaymentPage from './agenda-payment.tsx';

describe('KD8 — Pagamento no local e pedido do restante (T038)', () => {
  it('renderiza KD8 com os 4 meios no local e botão de pedido pelo app', () => {
    const html = renderToStaticMarkup(<ProAgendaPaymentPage />);
    expect(html).toContain('data-screen-code="KD8"');
    expect(html).toContain('Pagamento no check-out');
    expect(html).toContain('Dinheiro');
    expect(html).toContain('Maquininha própria');
    expect(html).toContain('Pix direto');
    expect(html).toContain('Registrar pagamento no local');
    expect(html).toContain('Cobrar restante pelo app');
  });
});
