/**
 * Agendamento do pagamento durante o expand da 0014 (`appointment_ref` CHAR(36) ao lado do antigo
 * `appointment_id` CHAR(26)): grava a coluna nova sempre e a antiga quando o id cabe; lê as duas.
 */
export function paymentAppointment(appointmentId: string): { appointment_ref: string; appointment_id: string | null } {
  return { appointment_ref: appointmentId, appointment_id: appointmentId.length <= 26 ? appointmentId : null };
}

/** Filtro dos pagamentos de um agendamento, pela coluna nova ou pela antiga. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function forAppointment(appointmentId: string): (eb: any) => any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (eb: any) => eb.or([eb('appointment_ref', '=', appointmentId), eb('appointment_id', '=', appointmentId)]);
}

/** Id do agendamento de uma linha de `payments_payment` (nova coluna primeiro). */
export function appointmentOf(row: { readonly appointment_ref?: unknown; readonly appointment_id?: unknown }): string {
  return String(row.appointment_ref ?? row.appointment_id);
}
