import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startIdentity, type IdentityEnv } from '../__tests__/identity-env.ts';
import { issueSession } from './issue.ts';
import { refreshSession } from './refresh.ts';
import { revokedKey, revokeSessions } from './revoke.ts';
import { hashRefresh, verifyAccess } from './tokens.ts';

// T009 — refresh rotativo e reutilização → família revogada (data-model.md `refresh_token.family_id`,
// `refresh_token.rotated_at`; REQ-IDN-030) e revogação em `sess:revoked:{sid}` (REQ-IDN-032).
let env: IdentityEnv;
beforeAll(async () => {
  env = await startIdentity();
});
afterAll(async () => env?.stop());

const deps = () => ({ db: env.db, key: env.key, revoked: env.revoked });
const resolve = async () => env.key.publicKey;

describe('sessões', () => {
  it('emite sessão com refresh guardado só como hash', async () => {
    const s = await issueSession(env.db, env.key, { subjectKind: 'consumer', subjectId: newId(), surface: 'consumer_app', deviceName: 'iPhone', country: 'BR' });
    const rows = await env.db.selectFrom('identity_refresh_token').selectAll().where('session_id', '=', uuidToBin(s.session_id)).execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).toEqual(hashRefresh(s.refresh_token));
    expect((await verifyAccess(s.access_token, resolve)).sid).toBe(s.session_id);
  });

  it('refresh rotativo: o novo vale, o antigo reutilizado revoga a família inteira', async () => {
    const s = await issueSession(env.db, env.key, { subjectKind: 'staff', subjectId: newId(), surface: 'tenant_web', activeTenantId: newId(), mfaAt: new Date() });
    const r1 = await refreshSession(deps(), s.refresh_token);
    expect(r1.session_id).toBe(s.session_id);
    expect(r1.refresh_token).not.toBe(s.refresh_token);
    const r2 = await refreshSession(deps(), r1.refresh_token);

    await expect(refreshSession(deps(), s.refresh_token)).rejects.toMatchObject({ code: 'identity.refresh_reused', status: 401 });
    // a família caiu: nem o token mais novo vale
    await expect(refreshSession(deps(), r2.refresh_token)).rejects.toMatchObject({ code: 'identity.refresh_invalid' });
    const session = await env.db.selectFrom('identity_session').select(['revoked_at', 'revoked_reason']).where('session_id', '=', uuidToBin(s.session_id)).executeTakeFirstOrThrow();
    expect(session.revoked_reason).toBe('reuse_detected');
    expect(env.revoked.keys.has(revokedKey(s.session_id))).toBe(true);
    const ev = await env.db.selectFrom('identity_outbox').select(['event_type', 'payload']).where('event_type', '=', 'identity.session.revoked.v1').execute();
    const last = ev.map((e) => (typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload) as { data: { session_ids: string[]; reason: string } }).at(-1);
    expect(last?.data).toEqual({ session_ids: [s.session_id], reason: 'reuse_detected' });
  });

  it('refresh desconhecido, de sessão revogada ou vencida → identity.refresh_invalid', async () => {
    await expect(refreshSession(deps(), 'x'.repeat(43))).rejects.toMatchObject({ code: 'identity.refresh_invalid' });
    const s = await issueSession(env.db, env.key, { subjectKind: 'consumer', subjectId: newId(), surface: 'consumer_web' });
    await revokeSessions(deps(), [s.session_id], 'user', { correlationId: newId() });
    await expect(refreshSession(deps(), s.refresh_token)).rejects.toMatchObject({ code: 'identity.refresh_invalid' });
    const old = await issueSession(env.db, env.key, { subjectKind: 'platform_admin', subjectId: newId(), surface: 'admin_web', now: new Date(Date.now() - 9 * 3_600_000) });
    await expect(refreshSession(deps(), old.refresh_token)).rejects.toMatchObject({ code: 'identity.refresh_invalid' });
  });
});
