// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { axe } from 'vitest-axe';
import { describe, expect, it } from 'vitest';
import ProAgendaPaymentPage from './agenda-payment.tsx';

describe('KD2 — Pagamento no local e pedido do restante (T038)', () => {
  it('renderiza KD2, registra pagamento no local, envia pedido pelo app e passa axe AA', async () => {
    const { container } = render(<ProAgendaPaymentPage />);
    expect(screen.getByText('Pagamento no check-out')).toBeTruthy();

    fireEvent.click(screen.getByText('Pix direto'));
    fireEvent.click(screen.getByText('Registrar pagamento no local'));
    expect(screen.getByRole('status').textContent).toContain('Pix direto');

    fireEvent.click(screen.getByText('Cobrar restante pelo app'));
    expect(screen.getByRole('status').textContent).toContain('enviado ao cliente');

    const results = await axe(container);
    expect(results.violations).toEqual([]);
  });
});
