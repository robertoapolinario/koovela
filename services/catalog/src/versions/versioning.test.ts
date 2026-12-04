import { describe, expect, it } from 'vitest';
import { planVersionInsert, resolveVersionAt, activateDueVersions, type VersionRecord } from './versions.ts';

const t = (iso: string) => new Date(iso);
const v = (over: Partial<VersionRecord> & Pick<VersionRecord, 'id' | 'number' | 'valid_from' | 'status'>): VersionRecord => ({
  created_at: t('2026-12-01T00:00:00.000Z'),
  ...over,
});

describe('versioning engine (T004; REQ-CAT-020/021, SC-003)', () => {
  it('versão scheduled passa a current na data e a anterior vira superseded', () => {
    const existing: VersionRecord[] = [
      v({ id: 'v1', number: 1, valid_from: t('2026-12-01T00:00:00.000Z'), status: 'current' }),
      v({ id: 'v2', number: 2, valid_from: t('2026-12-10T00:00:00.000Z'), status: 'scheduled' }),
    ];

    const updates = activateDueVersions(existing, t('2026-12-10T00:00:00.000Z'));
    expect(updates).toEqual([
      { id: 'v1', status: 'superseded' },
      { id: 'v2', status: 'current' },
    ]);
  });

  it('duas mudanças com a mesma vigência deixam a primeira como replaced', () => {
    const existing: VersionRecord[] = [
      v({ id: 'v1', number: 1, valid_from: t('2026-12-01T00:00:00.000Z'), status: 'current' }),
      v({ id: 'v2', number: 2, valid_from: t('2026-12-15T12:00:00.000Z'), status: 'scheduled' }),
    ];

    const plan = planVersionInsert(existing, { validFrom: t('2026-12-15T12:00:00.000Z'), now: t('2026-12-05T10:00:00.000Z') });
    expect(plan.nextNumber).toBe(3);
    expect(plan.newStatus).toBe('scheduled');
    expect(plan.replacedIds).toEqual(['v2']);
    expect(plan.supersededIds).toEqual([]);
  });

  it('versão vigente em T resolve passado, presente e futuro sem considerar replaced', () => {
    const versions: VersionRecord[] = [
      v({ id: 'v1', number: 1, valid_from: t('2026-12-01T00:00:00.000Z'), status: 'superseded' }),
      v({ id: 'v2', number: 2, valid_from: t('2026-12-05T00:00:00.000Z'), status: 'replaced' }),
      v({ id: 'v3', number: 3, valid_from: t('2026-12-05T00:00:00.000Z'), status: 'current' }),
      v({ id: 'v4', number: 4, valid_from: t('2026-12-20T00:00:00.000Z'), status: 'scheduled' }),
    ];

    expect(resolveVersionAt(versions, t('2026-11-30T00:00:00.000Z'))).toBeUndefined();
    expect(resolveVersionAt(versions, t('2026-12-02T00:00:00.000Z'))?.id).toBe('v1');
    expect(resolveVersionAt(versions, t('2026-12-05T00:00:00.000Z'))?.id).toBe('v3');
    expect(resolveVersionAt(versions, t('2026-12-19T23:59:59.000Z'))?.id).toBe('v3');
    expect(resolveVersionAt(versions, t('2026-12-20T00:00:00.000Z'))?.id).toBe('v4');
  });

  it('mudança imediata deixa a versão atual como superseded e cria number sequencial único', () => {
    const existing: VersionRecord[] = [
      v({ id: 'v1', number: 1, valid_from: t('2026-12-01T00:00:00.000Z'), status: 'current' }),
    ];
    const plan = planVersionInsert(existing, { validFrom: t('2026-12-04T12:00:00.000Z'), now: t('2026-12-04T12:00:00.000Z') });
    expect(plan.nextNumber).toBe(2);
    expect(plan.newStatus).toBe('current');
    expect(plan.supersededIds).toEqual(['v1']);
  });
});
