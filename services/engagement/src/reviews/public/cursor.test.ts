import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor } from './cursor.ts';

const reviewId = '01950000-0000-7000-8000-000000000001';

describe('cursor da lista de avaliações', () => {
  it('volta à mesma posição', () => {
    const position = { publishAt: new Date('2026-12-01T10:00:00.123Z'), reviewId };
    expect(decodeCursor(encodeCursor(position))).toEqual(position);
  });

  it.each([
    ['texto qualquer', 'abc'],
    ['data que não é número', Buffer.from(JSON.stringify(['ontem', reviewId])).toString('base64url')],
    ['id que não é uuid', Buffer.from(JSON.stringify([1, "' OR 1=1"])).toString('base64url')],
  ])('recusa %s', (_name, cursor) => {
    expect(decodeCursor(cursor)).toBeNull();
  });
});
