/**
 * Máquina de estados pura do agendamento (spec 009, T006; research R2; REQ-AGE-001/003/004).
 * Zero I/O e zero dependências externas de domínio/infraestrutura.
 */
export const APPOINTMENT_STATES = [
  'RASCUNHO',
  'PENDENTE_PAGAMENTO',
  'CONFIRMADO',
  'EM_ATENDIMENTO',
  'CONCLUIDO',
  'CANCELADO_USUARIO',
  'CANCELADO_ESTABELECIMENTO',
  'NO_SHOW',
  'REAGENDADO',
  'EXPIRADO',
] as const;

export type AppointmentState = (typeof APPOINTMENT_STATES)[number];

export const TRANSITION_ACTORS = ['consumer', 'staff', 'system', 'payments'] as const;

export type TransitionActor = (typeof TRANSITION_ACTORS)[number];

export type AppointmentEventType =
  | 'scheduling.appointment.drafted.v1'
  | 'scheduling.appointment.payment_pending.v1'
  | 'scheduling.appointment.confirmed.v1'
  | 'scheduling.appointment.expired.v1'
  | 'scheduling.appointment.rescheduled.v1'
  | 'scheduling.appointment.cancelled_by_consumer.v1'
  | 'scheduling.appointment.cancelled_by_business.v1'
  | 'scheduling.appointment.professional_changed.v1'
  | 'scheduling.appointment.checked_in.v1'
  | 'scheduling.appointment.completed.v1'
  | 'scheduling.appointment.no_show.v1'
  | 'scheduling.appointment.no_show_reverted.v1';

export interface TransitionRule {
  readonly from: AppointmentState;
  readonly to: AppointmentState;
  readonly actors: readonly TransitionActor[];
}

export const NO_SHOW_CORRECTION_WINDOW_MS = 48 * 3_600_000;
export const CHECK_IN_EARLY_WINDOW_MS = 30 * 60_000;
export const DEFAULT_NO_SHOW_TOLERANCE_MIN = 15;
export const FUTURE_APPOINTMENT_LIMIT = 5;

export const ALLOWED_TRANSITIONS: readonly TransitionRule[] = [
  { from: 'RASCUNHO', to: 'PENDENTE_PAGAMENTO', actors: ['consumer', 'staff', 'system'] },
  { from: 'RASCUNHO', to: 'CONFIRMADO', actors: ['consumer', 'staff', 'system'] },
  { from: 'RASCUNHO', to: 'EXPIRADO', actors: ['system'] },
  { from: 'PENDENTE_PAGAMENTO', to: 'CONFIRMADO', actors: ['payments', 'system'] },
  { from: 'PENDENTE_PAGAMENTO', to: 'EXPIRADO', actors: ['system'] },
  { from: 'PENDENTE_PAGAMENTO', to: 'CANCELADO_USUARIO', actors: ['consumer', 'system'] },
  { from: 'PENDENTE_PAGAMENTO', to: 'CANCELADO_ESTABELECIMENTO', actors: ['staff'] },
  { from: 'CONFIRMADO', to: 'EM_ATENDIMENTO', actors: ['staff'] },
  { from: 'CONFIRMADO', to: 'CANCELADO_USUARIO', actors: ['consumer', 'system'] },
  { from: 'CONFIRMADO', to: 'CANCELADO_ESTABELECIMENTO', actors: ['staff'] },
  { from: 'CONFIRMADO', to: 'REAGENDADO', actors: ['consumer', 'staff'] },
  { from: 'CONFIRMADO', to: 'NO_SHOW', actors: ['staff'] },
  { from: 'EM_ATENDIMENTO', to: 'CONCLUIDO', actors: ['staff'] },
  { from: 'NO_SHOW', to: 'CONFIRMADO', actors: ['staff'] },
  { from: 'NO_SHOW', to: 'CONCLUIDO', actors: ['staff'] },
];

const RULE_MAP = new Map<string, TransitionRule>(
  ALLOWED_TRANSITIONS.map((r) => [`${r.from}->${r.to}`, r]),
);

export const ACTIVE_OCCUPANCY_STATES: ReadonlySet<AppointmentState> = new Set([
  'RASCUNHO',
  'PENDENTE_PAGAMENTO',
  'CONFIRMADO',
  'EM_ATENDIMENTO',
]);

export const TERMINAL_STATES: ReadonlySet<AppointmentState> = new Set([
  'CONCLUIDO',
  'CANCELADO_USUARIO',
  'CANCELADO_ESTABELECIMENTO',
  'REAGENDADO',
  'EXPIRADO',
]);

export function isTerminalState(state: AppointmentState): boolean {
  return TERMINAL_STATES.has(state);
}

/** Agendamento CONCLUIDO nunca pode ser excluído (REQ-AGE-003 / DF 6.1 inv. 5). */
export function isDeletableState(state: AppointmentState): boolean {
  return state !== 'CONCLUIDO';
}

export function canTransition(
  from: AppointmentState,
  to: AppointmentState,
  actor: TransitionActor,
): boolean {
  const rule = RULE_MAP.get(`${from}->${to}`);
  return rule ? rule.actors.includes(actor) : false;
}

export class StateTransitionError extends Error {
  readonly code:
    | 'invalid_transition'
    | 'no_show_correction_window_expired'
    | 'concluded_delete_forbidden';
  readonly from: AppointmentState;
  readonly to?: AppointmentState;
  readonly actor: TransitionActor;

  constructor(
    code: 'invalid_transition' | 'no_show_correction_window_expired' | 'concluded_delete_forbidden',
    from: AppointmentState,
    actor: TransitionActor,
    to?: AppointmentState,
  ) {
    super(
      code === 'no_show_correction_window_expired'
        ? 'Correção de no-show permitida apenas em até 48 horas'
        : code === 'concluded_delete_forbidden'
          ? 'Agendamento concluído não pode ser excluído'
          : `Transição proibida: ${from} -> ${to ?? 'delete'} por ${actor}`,
    );
    this.code = code;
    this.from = from;
    this.actor = actor;
    if (to !== undefined) this.to = to;
  }
}

export function assertTransition(
  from: AppointmentState,
  to: AppointmentState,
  actor: TransitionActor,
  opts?: { readonly elapsedSinceNoShowMs?: number | undefined },
): void {
  if (!canTransition(from, to, actor)) {
    throw new StateTransitionError('invalid_transition', from, actor, to);
  }
  if (from === 'NO_SHOW') {
    const elapsed = opts?.elapsedSinceNoShowMs ?? 0;
    if (elapsed < 0 || elapsed > NO_SHOW_CORRECTION_WINDOW_MS) {
      throw new StateTransitionError('no_show_correction_window_expired', from, actor, to);
    }
  }
}

export function eventTypeForTransition(
  from: AppointmentState | null,
  to: AppointmentState,
): AppointmentEventType {
  if (from === null && to === 'RASCUNHO') return 'scheduling.appointment.drafted.v1';
  if (from === 'NO_SHOW' && (to === 'CONFIRMADO' || to === 'CONCLUIDO')) {
    return 'scheduling.appointment.no_show_reverted.v1';
  }
  switch (to) {
    case 'RASCUNHO':
      return 'scheduling.appointment.drafted.v1';
    case 'PENDENTE_PAGAMENTO':
      return 'scheduling.appointment.payment_pending.v1';
    case 'CONFIRMADO':
      return 'scheduling.appointment.confirmed.v1';
    case 'EXPIRADO':
      return 'scheduling.appointment.expired.v1';
    case 'REAGENDADO':
      return 'scheduling.appointment.rescheduled.v1';
    case 'CANCELADO_USUARIO':
      return 'scheduling.appointment.cancelled_by_consumer.v1';
    case 'CANCELADO_ESTABELECIMENTO':
      return 'scheduling.appointment.cancelled_by_business.v1';
    case 'EM_ATENDIMENTO':
      return 'scheduling.appointment.checked_in.v1';
    case 'CONCLUIDO':
      return 'scheduling.appointment.completed.v1';
    case 'NO_SHOW':
      return 'scheduling.appointment.no_show.v1';
  }
}

export type AppointmentCommand =
  | { readonly kind: 'require_payment'; readonly actor: TransitionActor }
  | { readonly kind: 'confirm'; readonly actor: TransitionActor }
  | { readonly kind: 'expire'; readonly actor: TransitionActor }
  | { readonly kind: 'check_in'; readonly actor: TransitionActor }
  | { readonly kind: 'check_out'; readonly actor: TransitionActor }
  | { readonly kind: 'cancel_by_consumer'; readonly actor: TransitionActor }
  | { readonly kind: 'cancel_by_business'; readonly actor: TransitionActor }
  | { readonly kind: 'reschedule'; readonly actor: TransitionActor }
  | { readonly kind: 'mark_no_show'; readonly actor: TransitionActor }
  | {
      readonly kind: 'revert_no_show';
      readonly actor: TransitionActor;
      readonly target: 'CONFIRMADO' | 'CONCLUIDO';
      readonly elapsedSinceNoShowMs: number;
    }
  | { readonly kind: 'delete'; readonly actor: TransitionActor };

export type CommandResult =
  | { readonly ok: true; readonly nextState: AppointmentState }
  | {
      readonly ok: false;
      readonly nextState: AppointmentState;
      readonly reason: 'invalid_transition' | 'no_show_correction_window_expired' | 'concluded_delete_forbidden';
    };

export function applyAppointmentCommand(
  current: AppointmentState,
  command: AppointmentCommand,
): CommandResult {
  if (command.kind === 'delete') {
    if (!isDeletableState(current)) {
      return { ok: false, nextState: current, reason: 'concluded_delete_forbidden' };
    }
    return { ok: false, nextState: current, reason: 'invalid_transition' };
  }
  const target: AppointmentState =
    command.kind === 'require_payment'
      ? 'PENDENTE_PAGAMENTO'
      : command.kind === 'confirm'
        ? 'CONFIRMADO'
        : command.kind === 'expire'
          ? 'EXPIRADO'
          : command.kind === 'check_in'
            ? 'EM_ATENDIMENTO'
            : command.kind === 'check_out'
              ? 'CONCLUIDO'
              : command.kind === 'cancel_by_consumer'
                ? 'CANCELADO_USUARIO'
                : command.kind === 'cancel_by_business'
                  ? 'CANCELADO_ESTABELECIMENTO'
                  : command.kind === 'reschedule'
                    ? 'REAGENDADO'
                    : command.kind === 'mark_no_show'
                      ? 'NO_SHOW'
                      : command.target;
  try {
    assertTransition(
      current,
      target,
      command.actor,
      command.kind === 'revert_no_show' ? { elapsedSinceNoShowMs: command.elapsedSinceNoShowMs } : undefined,
    );
    return { ok: true, nextState: target };
  } catch (e) {
    const code = e instanceof StateTransitionError ? e.code : 'invalid_transition';
    return { ok: false, nextState: current, reason: code };
  }
}
