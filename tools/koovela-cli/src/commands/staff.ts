import { loadKeys } from '@koovela/platform-config';
import { parseArgs } from './args.ts';
import { callCore, CoreError, type CallCore } from './core-client.ts';

/**
 * `pnpm koovela staff create-owner --tenant <uuid> --email <e-mail>` (spec 003, T055): convida o
 * primeiro Proprietário do tenant pelo mesmo caminho do aceite de convite (REQ-IDN-007): o e-mail
 * leva o link; no aceite a pessoa define a senha (12+, não vazada) e cadastra o segundo fator.
 * Localmente o e-mail chega no Mailpit (http://mail.koovela.localhost).
 */
export const STAFF_HELP = `uso: pnpm koovela staff <subcomando>

  create-owner --tenant <uuid> --email <e-mail>   convida o primeiro Proprietário do tenant
  create-sre --email <e-mail> [--name <nome>]      cria a primeira conta SRE da Gestão (link de ativação)`;

export async function staffCommand(argv: readonly string[], call: CallCore = callCore, token = () => loadKeys(['IDENTITY_SERVICE_TOKEN']).IDENTITY_SERVICE_TOKEN): Promise<number> {
  const { positional, flags } = parseArgs(argv);
  if (positional[0] === 'create-sre' && typeof flags.email === 'string') {
    const tk = token();
    try {
      const r = await call<{ account_id: string }>({ method: 'POST', path: '/v1/internal/identity/platform-admins', body: { email: flags.email, ...(typeof flags.name === 'string' ? { display_name: flags.name } : {}) }, headers: tk ? { authorization: `Bearer ${tk}` } : {} });
      console.log(`✔ conta SRE criada (${r.account_id}); o link de ativação foi por e-mail. Localmente: http://mail.koovela.localhost`);
      return 0;
    } catch (e) {
      console.error(`✖ ${e instanceof CoreError ? `${e.status} ${e.code}` : (e as Error).message}`);
      return 1;
    }
  }
  if (positional[0] !== 'create-owner' || typeof flags.tenant !== 'string' || typeof flags.email !== 'string') {
    console.log(STAFF_HELP);
    return 2;
  }
  const t = token();
  try {
    const r = await call<{ invitation_id: string; expires_at: string }>({
      method: 'POST',
      path: '/v1/internal/identity/owners',
      body: { tenant_id: flags.tenant, email: flags.email },
      headers: t ? { authorization: `Bearer ${t}` } : {},
    });
    console.log(`✔ convite de Proprietário enviado (${r.invitation_id}), vale até ${r.expires_at}. Localmente: http://mail.koovela.localhost`);
    return 0;
  } catch (e) {
    console.error(`✖ ${e instanceof CoreError ? `${e.status} ${e.code}` : (e as Error).message}`);
    return 1;
  }
}
