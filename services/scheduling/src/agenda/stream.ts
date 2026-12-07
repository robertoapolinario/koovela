import { EventEmitter } from 'node:events';
import type { AppointmentState } from '@koovela/domain-appointment-state';
import { newId } from '@koovela/platform-outbox';

export interface AgendaStreamEvent {
  readonly id: string;
  readonly tenant_id: string;
  readonly branch_id: string;
  readonly appointment_id: string;
  readonly state: AppointmentState;
  readonly event_type: string;
  readonly occurred_at: string;
}

const emitter = new EventEmitter();
emitter.setMaxListeners(200);

const recentByChannel = new Map<string, AgendaStreamEvent[]>();
const MAX_BUFFER = 100;

function channelKey(tenantId: string, branchId: string): string {
  return `${tenantId}:${branchId}`;
}

/** Publica mudança da agenda para o stream SSE `/v1/tenant/agenda/stream` (REQ-AGE-031). */
export function publishAgendaEvent(input: {
  readonly tenantId: string;
  readonly branchId: string;
  readonly appointmentId: string;
  readonly state: AppointmentState;
  readonly eventType: string;
  readonly occurredAt?: Date | undefined;
}): AgendaStreamEvent {
  const evt: AgendaStreamEvent = {
    id: newId(),
    tenant_id: input.tenantId,
    branch_id: input.branchId,
    appointment_id: input.appointmentId,
    state: input.state,
    event_type: input.eventType,
    occurred_at: (input.occurredAt ?? new Date()).toISOString(),
  };
  const key = channelKey(input.tenantId, input.branchId);
  const buf = recentByChannel.get(key) ?? [];
  buf.push(evt);
  if (buf.length > MAX_BUFFER) buf.shift();
  recentByChannel.set(key, buf);
  emitter.emit(key, evt);
  return evt;
}

export function subscribeAgendaStream(
  tenantId: string,
  branchId: string,
  lastEventId: string | undefined,
  onEvent: (evt: AgendaStreamEvent) => void,
): () => void {
  const key = channelKey(tenantId, branchId);
  if (lastEventId) {
    const buf = recentByChannel.get(key) ?? [];
    const idx = buf.findIndex((e) => e.id === lastEventId);
    if (idx >= 0) {
      for (const missed of buf.slice(idx + 1)) {
        onEvent(missed);
      }
    }
  }
  emitter.on(key, onEvent);
  return () => {
    emitter.off(key, onEvent);
  };
}
