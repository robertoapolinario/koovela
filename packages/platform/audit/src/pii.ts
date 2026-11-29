import { AuditRecordInvalid } from './record.ts';

/**
 * A trilha guarda identificadores, nunca nome, e-mail, celular, CPF ou conteúdo de negócio
 * (REQ-AUD-014; spec 004 "Dados pessoais"). Os campos livres (`details`, `target.id`) são varridos:
 * chave proibida ou valor com cara de e-mail, celular ou CPF recusa o registro.
 */
const FORBIDDEN_KEYS = /^(name|nome|display_name|full_name|email|e_mail|phone|celular|telefone|cpf|cnpj|birth_date|address|endereco|bank|account_number|pix|note|anotacao|password|token|secret)$/i;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const DIGITS = /\d[\d .()-]{9,}\d/;

function scan(value: unknown, path: string, out: string[]): void {
  if (typeof value === 'string') {
    if (EMAIL.test(value)) out.push(`${path} parece e-mail`);
    else if (DIGITS.test(value) && !/^[0-9a-f-]{36}$/i.test(value) && !/^\d{4}-\d{2}-\d{2}/.test(value)) out.push(`${path} parece celular ou documento`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => scan(v, `${path}/${i}`, out));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.test(k)) out.push(`${path}/${k} é dado pessoal ou de negócio`);
      scan(v, `${path}/${k}`, out);
    }
  }
}

export function assertNoPersonalData(record: { details?: Record<string, unknown> | undefined; target?: { id?: string } | null | undefined }): void {
  const problems: string[] = [];
  if (record.details) scan(record.details, '/details', problems);
  if (record.target?.id) scan(record.target.id, '/target/id', problems);
  if (problems.length > 0) throw new AuditRecordInvalid(problems);
}
