import type { Phase } from './migration.ts';
import { referencedTables, stripLiterals } from './sql.ts';

/**
 * DDL sem indisponibilidade (spec 002, T018; REQ-TEN-032; research R4):
 * - `ALTER TABLE`, `CREATE INDEX` e `DROP INDEX` numa tabela que já existe só com
 *   `ALGORITHM=INSTANT` ou `ALGORITHM=INPLACE, LOCK=NONE` (em qualquer fase);
 * - cópia e mudança de dados (`UPDATE`, `DELETE`, `INSERT … SELECT`) só na fase `migrate`, em lotes
 *   (`LIMIT`); fora dela, só `INSERT … VALUES` de dado de referência;
 * - `DROP TABLE` no `up` só na fase `contract` (no `down`, desfazer a criação é permitido).
 * Tabelas criadas pela própria migração ainda não têm leitores e ficam fora da regra de algoritmo.
 */
export type GuardCode = 'ddl_without_online_algorithm' | 'dml_outside_migrate' | 'unbatched_dml' | 'drop_outside_contract';

export interface GuardViolation {
  readonly code: GuardCode;
  readonly statement: string;
}

const online = (s: string) => /\balgorithm\s*=\s*instant\b/.test(s) || (/\balgorithm\s*=\s*inplace\b/.test(s) && /\block\s*=\s*none\b/.test(s));
const batched = (s: string) => /\blimit\s+(\?|\d+)/.test(s);

export function checkDdl(phase: Phase, statements: readonly string[], direction: 'up' | 'down' = 'up'): GuardViolation[] {
  const created = new Set<string>();
  const out: GuardViolation[] = [];
  for (const statement of statements) {
    const s = stripLiterals(statement).toLowerCase().replace(/\s+/g, ' ').trim();
    // Alvo do comando: a tabela do ALTER, ou a do `ON` de CREATE/DROP INDEX (não a do REFERENCES).
    const target = (/^alter table `?([\w$]+)`?/.exec(s) ?? /\bindex `?[\w$]+`? on `?([\w$]+)`?/.exec(s))?.[1];
    if (/^create (temporary )?table\b/.test(s)) {
      const t = referencedTables(statement)[0]?.table.toLowerCase();
      if (t) created.add(t);
      continue;
    }
    if (/^(alter table|create (unique |fulltext |spatial )?index|drop index)\b/.test(s)) {
      if (!(target && created.has(target)) && !online(s)) out.push({ code: 'ddl_without_online_algorithm', statement });
      continue;
    }
    if (direction === 'down') continue;
    if (/^drop table\b/.test(s)) {
      if (phase !== 'contract') out.push({ code: 'drop_outside_contract', statement });
      continue;
    }
    const isCopy = /^(update|delete)\b/.test(s) || (/^(insert|replace)\b/.test(s) && /\bselect\b/.test(s));
    if (!isCopy) continue;
    if (phase !== 'migrate') out.push({ code: 'dml_outside_migrate', statement });
    else if (!batched(s)) out.push({ code: 'unbatched_dml', statement });
  }
  return out;
}
