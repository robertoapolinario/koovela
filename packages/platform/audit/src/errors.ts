/** Registro fora do `audit-record.v1` ou com dado pessoal (spec 004, REQ-AUD-002/014). */
export class AuditRecordInvalid extends Error {
  readonly problems: readonly string[];
  constructor(problems: readonly string[]) {
    super(`registro de auditoria inválido: ${problems.join('; ')}`);
    this.name = 'AuditRecordInvalid';
    this.problems = problems;
  }
}
