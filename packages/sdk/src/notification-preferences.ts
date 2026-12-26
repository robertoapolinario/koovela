/**
 * Preferências de aviso do consumidor (telas W20 e C18; REQ-NOT-040) no formato do contrato
 * `notification.openapi.yaml`: um mapa de grupo para a lista de canais ligados.
 */
export const PREFERENCE_SWITCHES = ['push', 'sms', 'email', 'whatsapp'] as const;
export type PreferenceSwitch = (typeof PREFERENCE_SWITCHES)[number];

export type ConsumerPreferenceGroup = 'essential' | 'reminders' | 'post_service';
type Channel = PreferenceSwitch | 'browser' | 'inbox';

export interface PreferenceGroup {
  readonly group: ConsumerPreferenceGroup;
  readonly label: string;
  readonly channels: Readonly<Record<PreferenceSwitch, boolean>>;
  /** Canal sem chave na tela: vai e volta sem mudar. */
  readonly browser: boolean;
}

export interface PreferencesPayload {
  readonly groups?: Readonly<Record<string, readonly string[]>>;
}

/** Aplica a resposta da API; grupo ausente ou fora do formato mantém o que a tela já tinha. */
export function applyPreferences(groups: readonly PreferenceGroup[], payload: PreferencesPayload | null | undefined): PreferenceGroup[] {
  return groups.map((g) => {
    const on = payload?.groups?.[g.group];
    if (!Array.isArray(on)) return g;
    const has = (c: Channel) => on.includes(c);
    return {
      ...g,
      channels: { push: has('push'), sms: has('sms'), email: has('email'), whatsapp: has('whatsapp') },
      browser: has('browser'),
    };
  });
}

/** Corpo do PUT. A central de avisos está sempre ligada. */
export function preferencesBody(groups: readonly PreferenceGroup[]): { groups: Record<string, Channel[]> } {
  return {
    groups: Object.fromEntries(
      groups.map((g): [string, Channel[]] => [
        g.group,
        [...PREFERENCE_SWITCHES.filter((c) => g.channels[c]), ...(g.browser ? (['browser'] as const) : []), 'inbox'],
      ]),
    ),
  };
}
