import { describe, expect, it } from 'vitest';
import { applyPreferences, preferencesBody, type PreferenceGroup } from './notification-preferences.ts';

const off = { push: false, sms: false, email: false, whatsapp: false };
const screen: PreferenceGroup[] = [
  { group: 'essential', label: 'Essenciais', channels: { ...off, push: true }, browser: false },
  { group: 'reminders', label: 'Lembretes', channels: off, browser: false },
];

describe('preferências de aviso nas telas (REQ-NOT-040)', () => {
  it('manda grupo e canais no formato do contrato, sempre com a central', () => {
    expect(preferencesBody(screen)).toEqual({ groups: { essential: ['push', 'inbox'], reminders: ['inbox'] } });
  });

  it('mostra o que a API devolve e não perde o canal que a tela não exibe', () => {
    const groups = { essential: ['sms', 'browser', 'inbox'], reminders: ['email', 'inbox'] };
    const shown = applyPreferences(screen, { groups });
    expect(shown[0]).toEqual({ group: 'essential', label: 'Essenciais', channels: { ...off, sms: true }, browser: true });
    expect(preferencesBody(shown)).toEqual({ groups });
  });

  it('mantém a tela quando a resposta não traz o grupo ou vem em outro formato', () => {
    expect(applyPreferences(screen, null)).toEqual(screen);
    expect(applyPreferences(screen, { groups: { reminders: ['sms'] } })[0]).toEqual(screen[0]);
    expect(applyPreferences(screen, { groups: [] as never })).toEqual(screen);
  });
});
