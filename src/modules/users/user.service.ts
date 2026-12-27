import type { DatabaseClient } from '../../config/database.js';
import type { User } from '../../generated/prisma/client.js';
import { isUniqueViolation } from '../whatsapp/message.repository.js';

export type UserRecord = User;

export interface UserDefaults {
  currency: string;
  timezone: string;
}

const WA_ID = /^[1-9][0-9]{6,14}$/;

/**
 * User lifecycle: auto-registration from WhatsApp, consent, activity tracking.
 * Every mutation that matters for compliance writes an audit-log row in the
 * same database transaction.
 */
export class UserService {
  constructor(
    private readonly db: DatabaseClient,
    private readonly defaults: UserDefaults,
  ) {}

  findByWaId(waId: string): Promise<UserRecord | null> {
    return this.db.user.findUnique({ where: { waId } });
  }

  /**
   * Returns the user for a WhatsApp id, creating it (with default preferences)
   * on first contact. Safe under concurrency: a lost race re-reads the winner.
   */
  async findOrRegister(
    waId: string,
    profileName: string | undefined,
  ): Promise<{ user: UserRecord; created: boolean }> {
    if (!WA_ID.test(waId)) throw new Error('invalid WhatsApp id');
    const existing = await this.findByWaId(waId);
    if (existing) return { user: existing, created: false };

    try {
      const user = await this.db.$transaction(async (tx) => {
        const u = await tx.user.create({
          data: {
            waId,
            phoneNumber: `+${waId}`,
            fullName: profileName ?? null,
            currency: this.defaults.currency,
            timezone: this.defaults.timezone,
            notificationPreference: { create: {} },
          },
        });
        await tx.auditLog.create({
          data: {
            userId: u.id,
            actor: 'SYSTEM',
            action: 'CREATE',
            entityType: 'User',
            entityId: u.id,
            after: { status: u.status, currency: u.currency, timezone: u.timezone, source: 'whatsapp' },
          },
        });
        return u;
      });
      return { user, created: true };
    } catch (err) {
      if (isUniqueViolation(err)) {
        const winner = await this.findByWaId(waId);
        if (winner) return { user: winner, created: false };
      }
      throw err;
    }
  }

  hasConsented(user: UserRecord, currentVersion: string): boolean {
    return user.consentVersion === currentVersion && user.consentAcceptedAt !== null;
  }

  async acceptConsent(
    user: UserRecord,
    version: string,
    sourceMessageId: string | null,
  ): Promise<UserRecord> {
    return this.db.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: user.id },
        data: { consentVersion: version, consentAcceptedAt: new Date() },
      });
      await tx.auditLog.create({
        data: {
          userId: user.id,
          actor: 'USER',
          action: 'UPDATE',
          entityType: 'User',
          entityId: user.id,
          before: { consentVersion: user.consentVersion },
          after: { consentVersion: version },
          sourceMessageId,
        },
      });
      return updated;
    });
  }

  /** Monotonic update of last_inbound_at (drives the 24h service window). */
  async touchLastInbound(userId: string, at: Date): Promise<void> {
    await this.db.user.updateMany({
      where: { id: userId, OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: at } }] },
      data: { lastInboundAt: at },
    });
  }
}
