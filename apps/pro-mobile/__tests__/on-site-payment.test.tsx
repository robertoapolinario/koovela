import { fireEvent, render, screen } from '@testing-library/react-native';
import ProOnSitePaymentScreen from '../app/agenda/payment.tsx';

describe('K02 — Pagamento no local e pedido pelo app (T038)', () => {
  it('registra pagamento no local e envia pedido de restante pelo app', async () => {
    await render(<ProOnSitePaymentScreen />);

    expect(await screen.findByText('Pagamento no check-out')).toBeTruthy();
    await fireEvent.press(screen.getByText('Pix direto'));
    await fireEvent.press(screen.getByText('Registrar pagamento no local'));
    expect(await screen.findByText(/Recebido \(Pix direto\): R\$ 100,00/)).toBeTruthy();

    await fireEvent.press(screen.getByText('Cobrar restante pelo app'));
    expect(await screen.findByText(/Pedido pelo app enviado: R\$ 100,00/)).toBeTruthy();
  });
});
