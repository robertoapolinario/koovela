import { describe, expect, it } from 'vitest';
import { NotificationGrouper } from './grouping.js';

describe('NotificationGrouper (T033)', () => {
  it('groups 3 non-urgent notifications for the same recipient within 10 min into 1 (REQ-NOT-034)', () => {
    const grouper = new NotificationGrouper();
    const base = new Date('2026-12-15T10:00:00Z');

    expect(grouper.enqueue({ recipientId: 'c-1', typeCode: 'a', subject: 'Aviso 1', receivedAt: base })).toBeNull();
    expect(
      grouper.enqueue({ recipientId: 'c-1', typeCode: 'b', subject: 'Aviso 2', receivedAt: new Date(base.getTime() + 60_000) }),
    ).toBeNull();

    const grouped = grouper.enqueue({
      recipientId: 'c-1',
      typeCode: 'c',
      subject: 'Aviso 3',
      receivedAt: new Date(base.getTime() + 120_000),
    });
    expect(grouped).not.toBeNull();
    expect(grouped?.count).toBe(3);
    expect(grouped?.subjects).toEqual(['Aviso 1', 'Aviso 2', 'Aviso 3']);
  });
});
