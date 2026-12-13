import { describe, expect, it } from 'vitest';
import { renderNotification } from './render.js';

describe('Template privacy and discreet service rendering (T008)', () => {
  it('never includes notes, annotations, or health data in rendered output', () => {
    const rendered = renderNotification({
      typeCode: 'appointment_confirmed',
      channel: 'sms',
      locale: 'pt-BR',
      variables: {
        consumerName: 'Ana',
        businessName: 'Clínica Vida',
        serviceName: 'Consulta',
        dateTime: '20/12 às 09:00',
        manageUrl: 'https://koovela.com/a/xyz',
      },
    });
    expect(rendered.text).not.toMatch(/observa[çc][ãa]o|anota[çc][ãa]o|prontu[áa]rio|diagn[óo]stico/i);
  });

  it('renders discreet service as "seu atendimento em {estabelecimento}" (REQ-NOT-033, SC-007)', () => {
    const rendered = renderNotification({
      typeCode: 'appointment_confirmed',
      channel: 'sms',
      locale: 'pt-BR',
      isDiscreetService: true,
      variables: {
        consumerName: 'Ana',
        businessName: 'Espaço Ser',
        serviceName: 'Terapia Específica',
        dateTime: '20/12 às 09:00',
        manageUrl: 'https://koovela.com/a/xyz',
      },
    });
    expect(rendered.text).toContain('seu atendimento em Espaço Ser');
    expect(rendered.text).not.toContain('Terapia Específica');
  });

  it('renders health category without price (REQ-NOT-033, SC-007)', () => {
    const rendered = renderNotification({
      typeCode: 'appointment_confirmed',
      channel: 'email',
      locale: 'pt-BR',
      isHealthCategory: true,
      variables: {
        consumerName: 'Carlos',
        businessName: 'Clínica Saúde',
        serviceName: 'Fisioterapia',
        dateTime: '21/12 às 15:00',
        manageUrl: 'https://koovela.com/a/abc',
        priceCents: 15000,
      },
    });
    expect(rendered.text).not.toContain('150');
    expect(rendered.text).not.toContain('R$');
    expect(rendered.html).not.toContain('150');
  });
});
