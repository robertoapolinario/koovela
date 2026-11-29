import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { canonicalJson, chainHash, GENESIS_HASH, merkleRoot, verifyChain, type ChainedRecord } from './chain.ts';

// T012 — hash = SHA-256(prev_hash ‖ JCS(registro)); alterar, remover ou reordenar quebra a cadeia.
const rec = (seq: number, action = 'team.invite'): ChainedRecord => ({
  seq,
  audit_id: `0190f0a1-0000-7000-8000-${String(seq).padStart(12, '0')}`,
  occurred_at: '2026-11-29T12:00:00.000Z',
  category: 'tenant_admin',
  action,
  result: 'allowed',
  actor_id: '0190f0a1-0000-7000-8000-0000000000a1',
  actor_profile: 'owner',
  tenant_id: null,
  support_session_id: null,
  target_type: null,
  target_id: null,
  justification: null,
  ip: '203.0.113.7',
  request_id: '0190f0a1-0000-7000-8000-0000000000c1',
  correlation_id: '0190f0a1-0000-7000-8000-0000000000c2',
  source_domain: 'identity',
  details: { b: 1, a: [2, 1] },
});

function build(n: number) {
  const rows: { record: ChainedRecord; prev_hash: Buffer; hash: Buffer }[] = [];
  let prev: Buffer = GENESIS_HASH;
  for (let i = 1; i <= n; i++) {
    const record = rec(i);
    const hash = chainHash(prev, record);
    rows.push({ record, prev_hash: prev, hash });
    prev = hash;
  }
  return rows;
}

describe('cadeia da trilha', () => {
  it('JSON canônico independe da ordem das chaves', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
  });

  it('cadeia íntegra passa', () => {
    expect(verifyChain(build(5), { prev: GENESIS_HASH, seq: 1 })).toBeNull();
  });

  it('qualquer alteração, remoção ou troca de ordem aponta o primeiro registro inconsistente', () => {
    fc.assert(
      fc.property(fc.integer({ min: 3, max: 30 }), fc.nat(), fc.constantFrom('alter', 'remove', 'swap'), (n, k, kind) => {
        const rows = build(n);
        const i = 1 + (k % (n - 2));
        if (kind === 'alter') rows[i] = { ...rows[i]!, record: { ...rows[i]!.record, justification: 'x' } };
        if (kind === 'remove') rows.splice(i, 1);
        if (kind === 'swap') [rows[i], rows[i + 1]] = [rows[i + 1]!, rows[i]!];
        const broken = verifyChain(rows, { prev: GENESIS_HASH, seq: 1 });
        expect(broken).not.toBeNull();
        expect(broken!.seq).toBe(i + 1);
      }),
    );
  });

  it('raiz de Merkle muda com qualquer hash do dia', () => {
    const hashes = build(7).map((r) => r.hash);
    const root = merkleRoot(hashes);
    expect(merkleRoot([...hashes])).toEqual(root);
    expect(merkleRoot([...hashes.slice(0, 6), Buffer.alloc(32, 1)])).not.toEqual(root);
  });
});
