import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startBackoffice, type BackofficeEnv } from '../__tests__/backoffice-env.ts';
import { openBackofficeCrypto, type BackofficeCrypto } from '../crypto.ts';
import { anonymizeSubject, displayNames, upsertSubject } from './subjects.ts';

// T020 — nomes de exibição cifrados e apagáveis sem tocar na trilha (REQ-AUD-014).
let env: BackofficeEnv;
let crypto: BackofficeCrypto;
beforeAll(async () => {
  env = await startBackoffice();
  crypto = await openBackofficeCrypto(env.db, randomBytes(32));
}, 180_000);
afterAll(async () => env?.stop());

describe('cadastro de pessoas da trilha', () => {
  it('guarda nome e e-mail cifrados, mostra o nome e apaga sem tocar na cadeia', async () => {
    const id = newId();
    await upsertSubject(env.db, crypto, { subjectId: id, displayName: 'Ana Souza', email: 'Ana@Exemplo.com.br' });
    const raw = await env.db.selectFrom('backoffice_audit_subject').selectAll().where('subject_id', '=', uuidToBin(id)).executeTakeFirstOrThrow();
    expect(raw.display_name).not.toContain('Ana');
    expect(raw.email).not.toContain('exemplo');
    expect((await displayNames(env.db, crypto, [id])).get(id)).toBe('Ana Souza');
    const head = await env.db.selectFrom('backoffice_audit_head').selectAll().executeTakeFirstOrThrow();
    await anonymizeSubject(env.db, id);
    expect((await displayNames(env.db, crypto, [id])).has(id)).toBe(false);
    // Anonimizado não volta a ter nome.
    await upsertSubject(env.db, crypto, { subjectId: id, displayName: 'Ana Souza' });
    expect((await displayNames(env.db, crypto, [id])).has(id)).toBe(false);
    expect(await env.db.selectFrom('backoffice_audit_head').selectAll().executeTakeFirstOrThrow()).toEqual(head);
  });
});
