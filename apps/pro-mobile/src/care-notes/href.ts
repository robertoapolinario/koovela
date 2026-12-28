import type { Href } from 'expo-router';

export interface CareNoteTarget {
  readonly appointmentId?: string | undefined;
  readonly consumerId: string;
  readonly consumerName?: string | null | undefined;
  readonly businessId?: string | undefined;
}

function query(target: CareNoteTarget): string {
  const q = new URLSearchParams({ consumer_id: target.consumerId });
  if (target.appointmentId) q.set('appointment_id', target.appointmentId);
  if (target.consumerName) q.set('consumer_name', target.consumerName);
  if (target.businessId) q.set('business_id', target.businessId);
  return q.toString();
}

/** Anotação do atendimento (Figma K02 212:1245). */
export const careNoteHref = (target: CareNoteTarget): Href => `/agenda/care-note?${query(target)}` as Href;

/** Histórico de anotações do cliente (Figma K02 212:1395). */
export const careNotesHref = (target: CareNoteTarget): Href => `/agenda/care-notes?${query(target)}` as Href;
