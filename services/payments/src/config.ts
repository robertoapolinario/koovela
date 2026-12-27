import { ConfigError, loadKeys, type KeyName } from '@koovela/platform-config';

/**
 * Valor de uma chave de configuração, ou `undefined` se ela estiver ausente. No dev e em produção os
 * segredos chegam como arquivos (Docker secrets, REQ-FND-081), não como variáveis de ambiente;
 * `loadKeys` lê os dois lugares, com o arquivo primeiro. Sem valor válido ali, vale a variável de
 * ambiente como está. Quem chama trata a ausência recusando a operação.
 */
export function configValue(key: KeyName): string | undefined {
  try {
    const value = loadKeys([key])[key];
    return value === undefined ? process.env[key] : String(value);
  } catch (err) {
    if (err instanceof ConfigError) return process.env[key];
    throw err;
  }
}
