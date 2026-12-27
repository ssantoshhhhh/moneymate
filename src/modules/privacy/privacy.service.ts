import type { DatabaseClient } from '../../config/database.js';
import { RETENTION } from '../../shared/constants/privacy.js';
import type { Logger } from '../../shared/utils/logger.js';
import type { ReportFileStore } from '../reports/file-store.js';
import type { UserRecord } from '../users/user.service.js';

/**
 * Data-subject rights: export everything, delete everything (after a grace
 * period), and retention-based purging of message text.
 */
export class PrivacyService {
  constructor(
    private readonly db: DatabaseClient,
    private readonly files: ReportFileStore,
    private readonly logger: Logger,
  ) {}

  /** Complete machine-readable export of the user's data. */
  async exportData(user: UserRecord): Promise<Buffer> {
    const id = user.id;
    const [
      accounts,
      categories,
      transactions,
      budgets,
      recurring,
      goals,
      contributions,
      prefs,
      reports,
      audit,
    ] = await Promise.all([
      this.db.account.findMany({ where: { userId: id } }),
      this.db.category.findMany({ where: { userId: id } }),
      this.db.transaction.findMany({
        where: { userId: id },
        include: { category: { select: { name: true } } },
        orderBy: { transactionDate: 'asc' },
      }),
      this.db.budget.findMany({ where: { userId: id }, include: { category: { select: { name: true } } } }),
      this.db.recurringTransaction.findMany({ where: { userId: id } }),
      this.db.savingsGoal.findMany({ where: { userId: id } }),
      this.db.savingsGoalContribution.findMany({ where: { userId: id } }),
      this.db.notificationPreference.findUnique({ where: { userId: id } }),
      this.db.generatedReport.findMany({
        where: { userId: id },
        select: {
          id: true,
          type: true,
          format: true,
          startDate: true,
          endDate: true,
          status: true,
          createdAt: true,
        },
      }),
      this.db.auditLog.findMany({ where: { userId: id }, orderBy: { createdAt: 'asc' } }),
    ]);
    const data = {
      exportedAt: new Date().toISOString(),
      format: 'moneymate-export-v1',
      profile: {
        phoneNumber: user.phoneNumber,
        name: user.fullName,
        currency: user.currency,
        timezone: user.timezone,
        consentVersion: user.consentVersion,
        consentAcceptedAt: user.consentAcceptedAt,
        createdAt: user.createdAt,
      },
      notificationPreferences: prefs,
      accounts,
      customCategories: categories,
      transactions: transactions.map(({ category, ...t }) => ({ ...t, category: category?.name ?? null })),
      budgets: budgets.map(({ category, ...b }) => ({ ...b, category: category?.name ?? 'Overall' })),
      recurringTransactions: recurring,
      savingsGoals: goals,
      savingsGoalContributions: contributions,
      reports,
      auditLog: audit,
    };
    await this.db.auditLog.create({
      data: { userId: id, actor: 'USER', action: 'EXPORT', entityType: 'User', entityId: id },
    });
    return Buffer.from(
      JSON.stringify(data, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v), 2),
    );
  }

  async requestDeletion(user: UserRecord): Promise<Date> {
    const now = new Date();
    await this.db.$transaction([
      this.db.user.update({
        where: { id: user.id },
        data: { status: 'DELETION_REQUESTED', deletionRequestedAt: now },
      }),
      this.db.auditLog.create({
        data: {
          userId: user.id,
          actor: 'USER',
          action: 'ACCOUNT_DELETION',
          entityType: 'User',
          entityId: user.id,
          after: { requestedAt: now.toISOString() },
        },
      }),
    ]);
    return new Date(now.getTime() + RETENTION.deletionGraceDays * 86_400_000);
  }

  async cancelDeletion(user: UserRecord): Promise<boolean> {
    const res = await this.db.user.updateMany({
      where: { id: user.id, status: 'DELETION_REQUESTED' },
      data: { status: 'ACTIVE', deletionRequestedAt: null },
    });
    if (res.count) {
      await this.db.auditLog.create({
        data: { userId: user.id, actor: 'USER', action: 'RESTORE', entityType: 'User', entityId: user.id },
      });
    }
    return res.count === 1;
  }

  /**
   * Permanently erases users whose grace period has passed: report files,
   * then the user row (FK cascade removes every owned row, including the
   * audit log), then any remaining messages keyed by their WhatsApp id.
   */
  async purgeDueDeletions(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - RETENTION.deletionGraceDays * 86_400_000);
    const due = await this.db.user.findMany({
      where: { status: 'DELETION_REQUESTED', deletionRequestedAt: { lt: cutoff } },
      take: 100,
    });
    for (const u of due) {
      await this.files.deleteUser(u.id);
      await this.db.$transaction([
        this.db.whatsAppMessage.deleteMany({ where: { peerWaId: u.waId } }),
        this.db.user.delete({ where: { id: u.id } }),
      ]);
      this.logger.info({ userId: u.id }, 'user data permanently deleted');
    }
    return due.length;
  }

  /** Retention: drop message text older than the retention window, and expired conversation state. */
  async purgeOldMessageText(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - RETENTION.messageTextDays * 86_400_000);
    const res = await this.db.whatsAppMessage.updateMany({
      where: { createdAt: { lt: cutoff }, textContent: { not: null } },
      data: { textContent: null },
    });
    await this.db.conversationState.deleteMany({ where: { expiresAt: { lt: now } } });
    return res.count;
  }
}
