import type { DatabaseClient } from '../../config/database.js';
import type {
  AuditAction,
  MessageDirection,
  MessageStatus,
  MessageType,
  Prisma,
  TransactionSource,
  TransactionType,
  UserStatus,
} from '../../generated/prisma/client.js';
import { addDays, startOfMonth, toDbDate, type Ymd } from '../../shared/utils/dates.js';

/**
 * Read-only queries behind the admin portal. Nothing here writes, so the
 * portal can never change a user's ledger. Every list is paginated.
 */

export const PAGE_SIZE = 50;
export const CSV_MAX_ROWS = 20_000;

export interface Page<T> {
  rows: T[];
  total: number;
  page: number;
  pages: number;
}

function paged<T>(rows: T[], total: number, page: number): Page<T> {
  return { rows, total, page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
}

const skip = (page: number) => (page - 1) * PAGE_SIZE;

const insensitive = (q: string) => ({ contains: q, mode: 'insensitive' as const });

const userBrief = { select: { id: true, fullName: true, phoneNumber: true } } as const;

/** `{ userId }` when the portal is scoped to one account, `{}` for all accounts. */
const owned = (userId: string | undefined) => (userId ? { userId } : {});

export interface TransactionFilter {
  page: number;
  user?: string | undefined;
  type?: TransactionType | undefined;
  category?: string | undefined;
  source?: TransactionSource | undefined;
  from?: Ymd | undefined;
  to?: Ymd | undefined;
  q?: string | undefined;
  deleted?: 'exclude' | 'include' | 'only' | undefined;
}

export interface MessageFilter {
  page: number;
  user?: string | undefined;
  direction?: MessageDirection | undefined;
  status?: MessageStatus | undefined;
  type?: MessageType | undefined;
  q?: string | undefined;
}

export interface AuditFilter {
  page: number;
  user?: string | undefined;
  entity?: string | undefined;
  action?: AuditAction | undefined;
}

export function transactionWhere(f: TransactionFilter): Prisma.TransactionWhereInput {
  const deleted =
    f.deleted === 'only' ? { deletedAt: { not: null } } : f.deleted === 'include' ? {} : { deletedAt: null };
  const range =
    f.from || f.to
      ? {
          transactionDate: {
            ...(f.from ? { gte: toDbDate(f.from) } : {}),
            ...(f.to ? { lte: toDbDate(f.to) } : {}),
          },
        }
      : {};
  return {
    ...deleted,
    ...range,
    ...(f.user ? { userId: f.user } : {}),
    ...(f.type ? { type: f.type } : {}),
    ...(f.category ? { categoryId: f.category } : {}),
    ...(f.source ? { source: f.source } : {}),
    ...(f.q ? { OR: [{ description: insensitive(f.q) }, { merchant: insensitive(f.q) }] } : {}),
  };
}

export class AdminRepository {
  constructor(private readonly db: DatabaseClient) {}

  // ------------------------------------------------------------------ overview

  async overview(today: Ymd, currency: string, userId?: string, now: Date = new Date()) {
    const monthStart = toDbDate(startOfMonth(today));
    const since30 = toDbDate(addDays(today, -29));
    const last24h = new Date(now.getTime() - 24 * 3600 * 1000);
    const last7d = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
    const u = owned(userId);
    const live = { deletedAt: null, ...u };

    const [
      users,
      activeUsers,
      newUsers,
      txCount,
      monthTotals,
      daily,
      topCategories,
      messages24h,
      failed24h,
      pendingStates,
      failedReports,
      recentTransactions,
      recentMessages,
      allTimeTx,
    ] = await Promise.all([
      this.db.user.count(),
      this.db.user.count({ where: { lastInboundAt: { gte: last7d } } }),
      this.db.user.count({ where: { createdAt: { gte: monthStart } } }),
      this.db.transaction.count({ where: { ...live, transactionDate: { gte: monthStart } } }),
      this.db.transaction.groupBy({
        by: ['type', 'currency'],
        where: { ...live, transactionDate: { gte: monthStart } },
        _sum: { amount: true },
        _count: true,
      }),
      this.db.transaction.groupBy({
        by: ['transactionDate', 'type'],
        where: { ...live, currency, type: { in: ['INCOME', 'EXPENSE'] }, transactionDate: { gte: since30 } },
        _sum: { amount: true },
      }),
      this.db.transaction.groupBy({
        by: ['categoryId'],
        where: { ...live, currency, type: 'EXPENSE', transactionDate: { gte: monthStart } },
        _sum: { amount: true },
        orderBy: { _sum: { amount: 'desc' } },
        take: 7,
      }),
      this.db.whatsAppMessage.groupBy({
        by: ['direction'],
        where: { ...u, createdAt: { gte: last24h } },
        _count: true,
      }),
      this.db.whatsAppMessage.count({ where: { ...u, status: 'FAILED', createdAt: { gte: last24h } } }),
      this.db.conversationState.count({ where: { ...u, expiresAt: { gt: now } } }),
      this.db.generatedReport.count({ where: { ...u, status: 'FAILED', createdAt: { gte: last7d } } }),
      this.db.transaction.findMany({
        where: live,
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: { user: userBrief, category: { select: { name: true } } },
      }),
      this.db.whatsAppMessage.findMany({
        where: { ...u, direction: 'INBOUND' },
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: { user: userBrief },
      }),
      this.db.transaction.count({ where: live }),
    ]);

    const categoryNames = await this.categoryNames(topCategories.map((c) => c.categoryId));
    return {
      users,
      activeUsers,
      newUsers,
      txCount,
      allTimeTx,
      monthTotals: monthTotals.map((g) => ({
        type: g.type,
        currency: g.currency,
        count: g._count,
        amount: g._sum.amount?.toString() ?? '0',
      })),
      daily: daily.map((g) => ({
        date: g.transactionDate,
        type: g.type,
        amount: g._sum.amount?.toString() ?? '0',
      })),
      topCategories: topCategories.map((g) => ({
        name: (g.categoryId && categoryNames.get(g.categoryId)) || 'Uncategorised',
        amount: g._sum.amount?.toString() ?? '0',
      })),
      messagesIn24h: messages24h.find((m) => m.direction === 'INBOUND')?._count ?? 0,
      messagesOut24h: messages24h.find((m) => m.direction === 'OUTBOUND')?._count ?? 0,
      failed24h,
      pendingStates,
      failedReports,
      recentTransactions,
      recentMessages,
    };
  }

  private async categoryNames(ids: (string | null)[]): Promise<Map<string, string>> {
    const wanted = ids.filter((x): x is string => Boolean(x));
    if (wanted.length === 0) return new Map();
    const rows = await this.db.category.findMany({
      where: { id: { in: wanted } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  // ------------------------------------------------------------------ account picker

  /** The account the portal is scoped to, or null when it no longer exists. */
  scopeUser(id: string) {
    return this.db.user.findUnique({
      where: { id },
      select: { id: true, fullName: true, phoneNumber: true, currency: true, timezone: true },
    });
  }

  /** Every account with the numbers shown on its picker card. */
  async accountCards(today: Ymd, q?: string) {
    const monthStart = toDbDate(startOfMonth(today));
    const where: Prisma.UserWhereInput = q
      ? { OR: [{ fullName: insensitive(q) }, { phoneNumber: { contains: q } }, { waId: { contains: q } }] }
      : {};
    const [rows, month] = await Promise.all([
      this.db.user.findMany({
        where,
        orderBy: [{ lastInboundAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        take: 500,
        select: {
          id: true,
          fullName: true,
          phoneNumber: true,
          status: true,
          currency: true,
          lastInboundAt: true,
          createdAt: true,
          _count: { select: { transactions: true, messages: true } },
        },
      }),
      this.db.transaction.groupBy({
        by: ['userId', 'type', 'currency'],
        where: { deletedAt: null, transactionDate: { gte: monthStart }, type: { in: ['INCOME', 'EXPENSE'] } },
        _sum: { amount: true },
      }),
    ]);
    const sum = (userId: string, type: string, currency: string) =>
      month
        .find((m) => m.userId === userId && m.type === type && m.currency === currency)
        ?._sum.amount?.toString() ?? '0';
    return rows.map((r) => ({
      ...r,
      monthIncome: sum(r.id, 'INCOME', r.currency),
      monthExpense: sum(r.id, 'EXPENSE', r.currency),
    }));
  }

  // ------------------------------------------------------------------ users

  async users(f: { page: number; q?: string | undefined; status?: UserStatus | undefined }) {
    const where: Prisma.UserWhereInput = {
      ...(f.status ? { status: f.status } : {}),
      ...(f.q
        ? {
            OR: [
              { fullName: insensitive(f.q) },
              { phoneNumber: { contains: f.q } },
              { waId: { contains: f.q } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.user.findMany({
        where,
        orderBy: [{ lastInboundAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
        skip: skip(f.page),
        take: PAGE_SIZE,
        include: { _count: { select: { transactions: true, messages: true, accounts: true } } },
      }),
      this.db.user.count({ where }),
    ]);
    return paged(rows, total, f.page);
  }

  async user(id: string, today: Ymd) {
    const user = await this.db.user.findUnique({
      where: { id },
      include: {
        accounts: { orderBy: [{ isArchived: 'asc' }, { name: 'asc' }] },
        notificationPreference: true,
        conversationState: true,
        savingsGoals: { orderBy: { createdAt: 'desc' } },
        budgets: { where: { effectiveTo: null }, include: { category: { select: { name: true } } } },
        recurringTransactions: {
          orderBy: { createdAt: 'desc' },
          include: { category: { select: { name: true } } },
        },
        categories: { orderBy: [{ kind: 'asc' }, { name: 'asc' }] },
        _count: { select: { transactions: true, messages: true, reports: true, auditLogs: true } },
      },
    });
    if (!user) return null;
    const monthStart = toDbDate(startOfMonth(today));
    const [monthTotals, allTotals, transactions, messages] = await Promise.all([
      this.db.transaction.groupBy({
        by: ['type', 'currency'],
        where: { userId: id, deletedAt: null, transactionDate: { gte: monthStart } },
        _sum: { amount: true },
      }),
      this.db.transaction.groupBy({
        by: ['type', 'currency'],
        where: { userId: id, deletedAt: null },
        _sum: { amount: true },
      }),
      this.db.transaction.findMany({
        where: { userId: id },
        orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
        take: 15,
        include: { category: { select: { name: true } }, account: { select: { name: true } } },
      }),
      this.db.whatsAppMessage.findMany({ where: { userId: id }, orderBy: { createdAt: 'desc' }, take: 15 }),
    ]);
    const totals = (rows: typeof monthTotals) =>
      rows.map((g) => ({ type: g.type, currency: g.currency, amount: g._sum.amount?.toString() ?? '0' }));
    return { user, monthTotals: totals(monthTotals), allTotals: totals(allTotals), transactions, messages };
  }

  /** For filter dropdowns. */
  userOptions() {
    return this.db.user.findMany({
      select: { id: true, fullName: true, phoneNumber: true },
      orderBy: [{ fullName: 'asc' }, { phoneNumber: 'asc' }],
      take: 500,
    });
  }

  categoryOptions(userId?: string) {
    return this.db.category.findMany({
      where: { isArchived: false, ...(userId ? { OR: [{ userId: null }, { userId }] } : {}) },
      select: { id: true, name: true, kind: true, userId: true },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
      take: 1000,
    });
  }

  // ------------------------------------------------------------------ transactions

  async transactions(f: TransactionFilter) {
    const where = transactionWhere(f);
    const [rows, total, totals] = await Promise.all([
      this.db.transaction.findMany({
        where,
        orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
        skip: skip(f.page),
        take: PAGE_SIZE,
        include: {
          user: userBrief,
          category: { select: { name: true } },
          account: { select: { name: true } },
        },
      }),
      this.db.transaction.count({ where }),
      this.db.transaction.groupBy({ by: ['type', 'currency'], where, _sum: { amount: true }, _count: true }),
    ]);
    return {
      ...paged(rows, total, f.page),
      totals: totals.map((g) => ({
        type: g.type,
        currency: g.currency,
        count: g._count,
        amount: g._sum.amount?.toString() ?? '0',
      })),
    };
  }

  transactionsForExport(f: TransactionFilter) {
    return this.db.transaction.findMany({
      where: transactionWhere(f),
      orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
      take: CSV_MAX_ROWS,
      include: {
        user: userBrief,
        category: { select: { name: true } },
        account: { select: { name: true } },
      },
    });
  }

  transaction(id: string) {
    return this.db.transaction.findUnique({
      where: { id },
      include: {
        user: userBrief,
        category: { select: { name: true } },
        account: { select: { name: true } },
        sourceMessage: true,
        recurring: { select: { id: true, description: true } },
        refundOf: { select: { id: true, description: true, amount: true, currency: true } },
      },
    });
  }

  auditFor(entityId: string) {
    return this.db.auditLog.findMany({ where: { entityId }, orderBy: { createdAt: 'asc' }, take: 100 });
  }

  // ------------------------------------------------------------------ messages

  async messages(f: MessageFilter) {
    const where: Prisma.WhatsAppMessageWhereInput = {
      ...(f.user ? { userId: f.user } : {}),
      ...(f.direction ? { direction: f.direction } : {}),
      ...(f.status ? { status: f.status } : {}),
      ...(f.type ? { type: f.type } : {}),
      ...(f.q ? { OR: [{ textContent: insensitive(f.q) }, { peerWaId: { contains: f.q } }] } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.whatsAppMessage.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: skip(f.page),
        take: PAGE_SIZE,
        include: { user: userBrief },
      }),
      this.db.whatsAppMessage.count({ where }),
    ]);
    return paged(rows, total, f.page);
  }

  // ------------------------------------------------------------------ other tables

  async accounts(page: number, userId?: string) {
    const where = owned(userId);
    const [rows, total] = await Promise.all([
      this.db.account.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: skip(page),
        take: PAGE_SIZE,
        include: { user: userBrief, _count: { select: { transactions: true } } },
      }),
      this.db.account.count({ where }),
    ]);
    return paged(rows, total, page);
  }

  async categories(userId?: string) {
    const [rows, usage] = await Promise.all([
      this.db.category.findMany({
        where: userId ? { OR: [{ userId: null }, { userId }] } : {},
        orderBy: [{ isSystem: 'desc' }, { kind: 'asc' }, { name: 'asc' }],
        include: { user: userBrief },
        take: 1000,
      }),
      this.db.transaction.groupBy({
        by: ['categoryId'],
        where: { deletedAt: null, ...owned(userId) },
        _count: true,
      }),
    ]);
    const counts = new Map(usage.map((u) => [u.categoryId, u._count]));
    return rows.map((r) => ({ ...r, used: counts.get(r.id) ?? 0 }));
  }

  async budgets(page: number, userId?: string) {
    const where = owned(userId);
    const [rows, total] = await Promise.all([
      this.db.budget.findMany({
        where,
        orderBy: [{ effectiveTo: { sort: 'desc', nulls: 'first' } }, { effectiveFrom: 'desc' }],
        skip: skip(page),
        take: PAGE_SIZE,
        include: { user: userBrief, category: { select: { name: true } } },
      }),
      this.db.budget.count({ where }),
    ]);
    return paged(rows, total, page);
  }

  async recurring(page: number, userId?: string) {
    const where = owned(userId);
    const [rows, total] = await Promise.all([
      this.db.recurringTransaction.findMany({
        where,
        orderBy: [{ status: 'asc' }, { nextRunDate: { sort: 'asc', nulls: 'last' } }],
        skip: skip(page),
        take: PAGE_SIZE,
        include: { user: userBrief, category: { select: { name: true } } },
      }),
      this.db.recurringTransaction.count({ where }),
    ]);
    return paged(rows, total, page);
  }

  async goals(page: number, userId?: string) {
    const where = owned(userId);
    const [rows, total] = await Promise.all([
      this.db.savingsGoal.findMany({
        where,
        orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
        skip: skip(page),
        take: PAGE_SIZE,
        include: { user: userBrief, _count: { select: { contributions: true } } },
      }),
      this.db.savingsGoal.count({ where }),
    ]);
    return paged(rows, total, page);
  }

  async reports(page: number, userId?: string) {
    const where = owned(userId);
    const [rows, total] = await Promise.all([
      this.db.generatedReport.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: skip(page),
        take: PAGE_SIZE,
        include: { user: userBrief },
      }),
      this.db.generatedReport.count({ where }),
    ]);
    return paged(rows, total, page);
  }

  async notifications(page: number, userId?: string) {
    const where = owned(userId);
    const [rows, total] = await Promise.all([
      this.db.notificationLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: skip(page),
        take: PAGE_SIZE,
        include: { user: userBrief },
      }),
      this.db.notificationLog.count({ where }),
    ]);
    return paged(rows, total, page);
  }

  async audit(f: AuditFilter) {
    const where: Prisma.AuditLogWhereInput = {
      ...(f.user ? { userId: f.user } : {}),
      ...(f.entity ? { entityType: f.entity } : {}),
      ...(f.action ? { action: f.action } : {}),
    };
    const [rows, total] = await Promise.all([
      this.db.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: skip(f.page),
        take: PAGE_SIZE,
        include: { user: userBrief },
      }),
      this.db.auditLog.count({ where }),
    ]);
    return paged(rows, total, f.page);
  }

  async auditEntityTypes(userId?: string): Promise<string[]> {
    const rows = await this.db.auditLog.findMany({
      where: owned(userId),
      distinct: ['entityType'],
      select: { entityType: true },
      orderBy: { entityType: 'asc' },
    });
    return rows.map((r) => r.entityType);
  }

  conversations(userId?: string) {
    return this.db.conversationState.findMany({
      where: owned(userId),
      orderBy: { updatedAt: 'desc' },
      take: 200,
      include: { user: userBrief },
    });
  }

  async tableCounts(userId?: string) {
    const where = owned(userId);
    const [
      users,
      transactions,
      messages,
      accounts,
      categories,
      budgets,
      recurring,
      goals,
      reports,
      notifications,
      audit,
    ] = await Promise.all([
      this.db.user.count(),
      this.db.transaction.count({ where }),
      this.db.whatsAppMessage.count({ where }),
      this.db.account.count({ where }),
      this.db.category.count({ where: userId ? { OR: [{ userId: null }, { userId }] } : {} }),
      this.db.budget.count({ where }),
      this.db.recurringTransaction.count({ where }),
      this.db.savingsGoal.count({ where }),
      this.db.generatedReport.count({ where }),
      this.db.notificationLog.count({ where }),
      this.db.auditLog.count({ where }),
    ]);
    return {
      users,
      transactions,
      messages,
      accounts,
      categories,
      budgets,
      recurring,
      goals,
      reports,
      notifications,
      audit,
    };
  }
}

export type Overview = Awaited<ReturnType<AdminRepository['overview']>>;
export type AccountCard = Awaited<ReturnType<AdminRepository['accountCards']>>[number];
export type ScopedUser = NonNullable<Awaited<ReturnType<AdminRepository['scopeUser']>>>;
export type UserDetail = NonNullable<Awaited<ReturnType<AdminRepository['user']>>>;
export type TransactionPage = Awaited<ReturnType<AdminRepository['transactions']>>;
export type TransactionRow = TransactionPage['rows'][number];
export type TransactionDetail = NonNullable<Awaited<ReturnType<AdminRepository['transaction']>>>;
export type MessagePage = Awaited<ReturnType<AdminRepository['messages']>>;
