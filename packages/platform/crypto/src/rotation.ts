import { decrypt, encrypt, keyVersionOf } from './envelope.ts';
import type { Keyring } from './keys.ts';

/**
 * Rotação da DEK (spec 003, research R9): depois de `rotate`, o job em lote do `workers` reescreve,
 * em lotes, os valores cifrados com versões antigas, até não sobrar nenhum. O domínio diz como
 * buscar as linhas antigas e como gravar; aqui só se decifra e cifra de novo, coluna por coluna.
 */
export interface ReencryptSource<Row> {
  /** Até `limit` linhas com algum valor cifrado em versão abaixo de `version`. */
  stale(limit: number, version: number): Promise<readonly Row[]>;
  /** Colunas cifradas da linha: valor atual e contexto (AAD). */
  sealed(row: Row): Readonly<Record<string, { readonly value: string | null; readonly aad: string }>>;
  save(row: Row, updates: Readonly<Record<string, string>>): Promise<void>;
}

export async function reencryptAll<Row>(ring: Keyring, source: ReencryptSource<Row>, batchSize = 500): Promise<number> {
  let total = 0;
  for (;;) {
    const rows = await source.stale(batchSize, ring.current);
    if (rows.length === 0) return total;
    for (const row of rows) {
      const updates: Record<string, string> = {};
      for (const [col, { value, aad }] of Object.entries(source.sealed(row))) {
        if (value && keyVersionOf(value) < ring.current) updates[col] = encrypt(ring, decrypt(ring, value, aad), aad);
      }
      if (Object.keys(updates).length > 0) await source.save(row, updates);
      total++;
    }
  }
}
