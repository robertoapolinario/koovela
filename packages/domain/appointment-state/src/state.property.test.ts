import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_TRANSITIONS,
  APPOINTMENT_STATES,
  TRANSITION_ACTORS,
  applyAppointmentCommand,
  canTransition,
  eventTypeForTransition,
  isDeletableState,
  type AppointmentCommand,
  type AppointmentState,
  type TransitionActor,
} from './index.ts';

/**
 * Teste de propriedade da máquina de estados do agendamento (T005, portão de merge; REQ-AGE-001/003/004, SC-005/006).
 * Garante que nenhuma sequência arbitrária de comandos produz transição fora da tabela do research R2
 * e que CONCLUIDO não possui transição de saída nem pode ser excluído.
 */
const ALLOWED_SET = new Set<string>(
  ALLOWED_TRANSITIONS.flatMap((t) => t.actors.map((a) => `${t.from}->${t.to}:${a}`)),
);

const arbState = fc.constantFrom<AppointmentState>(...APPOINTMENT_STATES);
const arbActor = fc.constantFrom<TransitionActor>(...TRANSITION_ACTORS);
const arbCommand: fc.Arbitrary<AppointmentCommand> = fc.oneof(
  fc.record({ kind: fc.constant('require_payment' as const), actor: arbActor }),
  fc.record({ kind: fc.constant('confirm' as const), actor: arbActor }),
  fc.record({ kind: fc.constant('expire' as const), actor: arbActor }),
  fc.record({ kind: fc.constant('check_in' as const), actor: arbActor }),
  fc.record({ kind: fc.constant('check_out' as const), actor: arbActor }),
  fc.record({ kind: fc.constant('cancel_by_consumer' as const), actor: arbActor }),
  fc.record({ kind: fc.constant('cancel_by_business' as const), actor: arbActor }),
  fc.record({ kind: fc.constant('reschedule' as const), actor: arbActor }),
  fc.record({ kind: fc.constant('mark_no_show' as const), actor: arbActor }),
  fc.record({
    kind: fc.constant('revert_no_show' as const),
    actor: arbActor,
    target: fc.constantFrom<'CONFIRMADO' | 'CONCLUIDO'>('CONFIRMADO', 'CONCLUIDO'),
    elapsedSinceNoShowMs: fc.integer({ min: 0, max: 96 * 3_600_000 }),
  }),
  fc.record({ kind: fc.constant('delete' as const), actor: arbActor }),
);

describe('appointment state machine (propriedades)', () => {
  it('canTransition aceita estritamente a tabela do research R2', () => {
    fc.assert(
      fc.property(arbState, arbState, arbActor, (from, to, actor) => {
        const expected = ALLOWED_SET.has(`${from}->${to}:${actor}`);
        expect(canTransition(from, to, actor)).toBe(expected);
      }),
    );
  });

  it('nenhuma sequência de comandos gera transição proibida e CONCLUIDO nunca sai ou é excluído', () => {
    fc.assert(
      fc.property(arbState, fc.array(arbCommand, { maxLength: 30 }), (initial, commands) => {
        let state: AppointmentState = initial;
        for (const cmd of commands) {
          const prev = state;
          const res = applyAppointmentCommand(prev, cmd);
          if (res.ok) {
            if (prev === 'CONCLUIDO') {
              throw new Error(`CONCLUIDO transitou para ${res.nextState} via ${cmd.kind}`);
            }
            expect(ALLOWED_SET.has(`${prev}->${res.nextState}:${cmd.actor}`)).toBe(true);
            expect(eventTypeForTransition(prev, res.nextState)).toMatch(/^scheduling\.appointment\.[a-z_]+\.v1$/);
            state = res.nextState;
          } else {
            expect(res.nextState).toBe(prev);
            expect(state).toBe(prev);
          }
          if (cmd.kind === 'delete' && prev === 'CONCLUIDO') {
            expect(res.ok).toBe(false);
          }
        }
      }),
    );
  });

  it('CONCLUIDO não tem transições de saída e não é deletável', () => {
    expect(isDeletableState('CONCLUIDO')).toBe(false);
    for (const target of APPOINTMENT_STATES) {
      for (const actor of TRANSITION_ACTORS) {
        expect(canTransition('CONCLUIDO', target, actor)).toBe(false);
      }
    }
  });

  it('correção de NO_SHOW só é permitida em até 48 horas', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<'CONFIRMADO' | 'CONCLUIDO'>('CONFIRMADO', 'CONCLUIDO'),
        fc.integer({ min: 0, max: 120 * 3_600_000 }),
        (target, elapsedMs) => {
          const res = applyAppointmentCommand('NO_SHOW', {
            kind: 'revert_no_show',
            actor: 'staff',
            target,
            elapsedSinceNoShowMs: elapsedMs,
          });
          if (elapsedMs <= 48 * 3_600_000) {
            expect(res.ok).toBe(true);
            expect(res.nextState).toBe(target);
            expect(eventTypeForTransition('NO_SHOW', target)).toBe('scheduling.appointment.no_show_reverted.v1');
          } else {
            expect(res.ok).toBe(false);
            if (!res.ok) expect(res.reason).toBe('no_show_correction_window_expired');
          }
        },
      ),
    );
  });
});
