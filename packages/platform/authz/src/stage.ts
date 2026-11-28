import { AppError } from '@koovela/platform-errors';

/**
 * Etapa 2 exigida (spec 003, T036; REQ-IDN-003): a ação precisa de e-mail, CPF e data de nascimento.
 * Qualquer domínio responde com este erro; o cliente abre a etapa 2 e volta para `return_to`.
 */
export function stage2Required(returnTo: string): AppError {
  const safe = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/';
  return new AppError('identity.stage2_required', 403, { returnTo: safe });
}
