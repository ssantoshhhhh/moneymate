import type { DatabaseClient } from '../../config/database.js';
import type { NotificationType } from '../../generated/prisma/client.js';
import { isUniqueViolation } from '../whatsapp/message.repository.js';

/**
 * Idempotency for proactive notifications: `claim` succeeds exactly once per
 * dedupe key, no matter how many scheduler runs or workers race for it.
 */
export class NotificationLogService {
  constructor(private readonly db: DatabaseClient) {}

  async claim(userId: string, type: NotificationType, dedupeKey: string): Promise<string | null> {
    try {
      const row = await this.db.notificationLog.create({ data: { userId, type, dedupeKey } });
      return row.id;
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  async complete(
    id: string,
    outcome: { status: 'SENT' | 'SKIPPED' | 'FAILED'; outboundMessageId?: string; error?: string },
  ): Promise<void> {
    await this.db.notificationLog.update({
      where: { id },
      data: {
        status: outcome.status,
        outboundMessageId: outcome.outboundMessageId ?? null,
        error: outcome.error?.slice(0, 200) ?? null,
        sentAt: outcome.status === 'SENT' ? new Date() : null,
      },
    });
  }
}
