import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

/**
 * `pnpm koovela otp last <celular>` (spec 003, T020; quickstart §1): o último SMS que o adaptador
 * `fake` registrou para o celular, no ambiente local. O `fake` guarda as mensagens no Redis
 * (`sms:fake:<E.164>`, as 10 últimas, por 1 hora); aqui só se lê. Nunca existe no dev e em produção
 * com provedor real.
 */
export const OTP_HELP = `uso: pnpm koovela otp last <celular>

  Mostra o código do último SMS de OTP enviado pelo adaptador fake (ambiente local).

     pnpm koovela otp aviso <celular>

  Mostra o texto do último aviso por SMS, com o link de gestão.`;

export type RedisRead = (args: readonly string[]) => Promise<string>;

export const fakeSmsKey = (e164: string): string => `sms:fake:${e164}`;

export const fakeNoticeKey = (e164: string): string => `sms:fake:aviso:${e164}`;

export async function otpCommand(argv: readonly string[], read: RedisRead): Promise<number> {
  const [sub, phone] = argv;
  if ((sub !== 'last' && sub !== 'aviso') || !phone) {
    console.log(OTP_HELP);
    return sub === 'help' || sub === '--help' ? 0 : 1;
  }
  const p = parsePhoneNumberFromString(phone, 'BR');
  if (!p?.isValid()) {
    console.error('✖ celular inválido');
    return 1;
  }
  const raw = (await read(['LINDEX', (sub === 'aviso' ? fakeNoticeKey : fakeSmsKey)(p.number), '0'])).trim();
  if (!raw) {
    console.error(`✖ nenhum SMS para ${p.number} na última hora`);
    return 1;
  }
  const msg = JSON.parse(raw) as { body?: string; at?: string };
  if (sub === 'aviso') {
    console.log(msg.body ?? raw);
    if (msg.at) console.error(`  enviado em ${msg.at}`);
    return 0;
  }
  const code = /\b(\d{6})\b/.exec(msg.body ?? '')?.[1];
  console.log(code ?? msg.body ?? raw);
  if (msg.at) console.error(`  enviado em ${msg.at}`);
  return code ? 0 : 1;
}
