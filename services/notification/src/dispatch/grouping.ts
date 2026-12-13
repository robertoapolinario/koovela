export interface PendingNonUrgent {
  recipientId: string;
  typeCode: string;
  subject: string;
  receivedAt: Date;
}

export interface GroupedNotification {
  recipientId: string;
  subjects: string[];
  count: number;
}

export class NotificationGrouper {
  private readonly buffer = new Map<string, PendingNonUrgent[]>();
  private readonly windowMs = 10 * 60 * 1000;

  enqueue(item: PendingNonUrgent): GroupedNotification | null {
    const list = this.buffer.get(item.recipientId) ?? [];
    const cutoff = item.receivedAt.getTime() - this.windowMs;
    const active = list.filter((x) => x.receivedAt.getTime() >= cutoff);
    active.push(item);
    this.buffer.set(item.recipientId, active);

    if (active.length >= 3) {
      this.buffer.delete(item.recipientId);
      return {
        recipientId: item.recipientId,
        subjects: active.map((x) => x.subject),
        count: active.length,
      };
    }
    return null;
  }
}
