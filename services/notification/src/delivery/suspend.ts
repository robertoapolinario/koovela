export type SuspendReason = 'bounce' | 'spam' | 'invalid_number' | 'invalid_token';

export interface DestinationState {
  destinationId: string;
  consumerId: string;
  channel: 'email' | 'sms' | 'push' | 'whatsapp';
  address: string;
  state: 'active' | 'suspended';
  suspendReason: SuspendReason | null;
  profileNotice: string | null;
  suspendedAt: Date | null;
}

const REASON_MESSAGES: Record<SuspendReason, string> = {
  bounce: 'E-mail devolvido pelo provedor. Atualize seu endereço de e-mail.',
  spam: 'E-mail marcado como spam. Confirme ou atualize seu endereço.',
  invalid_number: 'Número de telefone inválido. Atualize seu celular no perfil.',
  invalid_token: 'Token de push inválido. Reabra o aplicativo para renovar.',
};

/**
 * Suspensão de destinos pelos webhooks dos provedores (T050, REQ-NOT-065).
 */
export class DestinationSuspensionStore {
  private readonly destinations = new Map<string, DestinationState>();

  register(dest: Omit<DestinationState, 'state' | 'suspendReason' | 'profileNotice' | 'suspendedAt'>): DestinationState {
    const full: DestinationState = {
      ...dest,
      state: 'active',
      suspendReason: null,
      profileNotice: null,
      suspendedAt: null,
    };
    this.destinations.set(dest.destinationId, full);
    return full;
  }

  suspendByWebhook(
    destinationId: string,
    reason: SuspendReason,
    now: Date = new Date(),
  ): DestinationState | null {
    const dest = this.destinations.get(destinationId);
    if (!dest) return null;
    dest.state = 'suspended';
    dest.suspendReason = reason;
    dest.profileNotice = REASON_MESSAGES[reason];
    dest.suspendedAt = now;
    return { ...dest };
  }

  get(destinationId: string): DestinationState | null {
    const dest = this.destinations.get(destinationId);
    return dest ? { ...dest } : null;
  }
}
