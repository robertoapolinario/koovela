import { describe, expect, it } from 'vitest';
import { NOTIFICATION_CATALOG } from '../../seeds/catalog.js';
import { renderNotification } from '../templates/render.js';

describe('Catalog coverage (T032)', () => {
  it.each(NOTIFICATION_CATALOG)('renders valid pt-BR notification for catalog type $code', (entry) => {
    const channel = entry.allowedChannels[0] ?? 'inbox';
    const rendered = renderNotification({
      typeCode: entry.code,
      channel,
      locale: 'pt-BR',
      variables: {
        consumerName: 'Maria',
        businessName: 'Salão Koovela',
        serviceName: 'Corte',
        dateTime: '20/12 às 14:00',
        manageUrl: 'https://koovela.com/a/tok123',
        unsubscribeUrl: 'https://koovela.com/unsubscribe/tok123',
      },
    });
    expect(rendered.subject.length).toBeGreaterThan(0);
    expect(rendered.text.length).toBeGreaterThan(0);
  });
});
