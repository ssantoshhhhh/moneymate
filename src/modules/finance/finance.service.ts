import type { DatabaseClient } from '../../config/database.js';
import type { TransactionType } from '../../generated/prisma/client.js';
import { addDays, addMonths, diffDays, fromDbDate, toDbDate, type Ymd } from '../../shared/utils/dates.js';
import { money, sumMoney, ZERO, type MoneyValue } from '../../shared/utils/money.js';
import { compare, summarize, type LedgerRow, type PeriodComparison, type Summary } from './calculator.js';

export interface AccountBalance {
  accountId: string;
  name: string;
  type: string;
  currency: string;
  balance: MoneyValue;
  asOf: Ymd;
}

export interface BalanceReport {
  /** Accounts with an opening balance (reliable balances). */
  accounts: AccountBalance[];
  /** Accounts without an opening balance - balance unknown. */
  accountsWithoutOpening: string[];
  /** Transactions not linked to any account (not part of any balance). */
  untrackedCount: number;
  /** Fallback when no reliable balance exists: income + refunds − expenses since first record. */
  netCashFlowSinceStart: MoneyValue;
  firstRecordDate: Ymd | null;
}

/**
 * Database access for financial calculations. Always user-scoped; returns
 * plain LedgerRows that the pure calculator consumes.
 */
export class FinanceService {
  constructor(private readonly db: DatabaseClient) {}

  /** Rows in [start, end] (inclusive dates) = half-open [start, end+1) query. */
  async ledger(
    userId: string,
    start: Ymd,
    end: Ymd,
    filter: { types?: TransactionType[]; categoryIds?: string[] } = {},
  ): Promise<LedgerRow[]> {
    const rows = await this.db.transaction.findMany({
      where: {
        userId,
        deletedAt: null,
        transactionDate: { gte: toDbDate(start), lt: toDbDate(addDays(end, 1)) },
        ...(filter.types && { type: { in: filter.types } }),
        ...(filter.categoryIds && { categoryId: { in: filter.categoryIds } }),
      },
      include: { category: { select: { name: true } }, account: { select: { name: true } } },
      orderBy: [{ transactionDate: 'asc' }, { transactionTime: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((t) => ({
      id: t.id,
      type: t.type,
      amount: t.amount.toString(),
      currency: t.currency,
      category: t.category?.name ?? null,
      date: fromDbDate(t.transactionDate),
      time: t.transactionTime ? t.transactionTime.toISOString().slice(11, 16) : null,
      description: t.description,
      merchant: t.merchant,
      paymentMethod: t.paymentMethod,
      source: t.source,
      transferDirection: t.transferDirection,
      accountId: t.accountId,
      accountName: t.account?.name ?? null,
      createdAt: t.createdAt.toISOString(),
    }));
  }

  async summary(
    userId: string,
    currency: string,
    start: Ymd,
    end: Ymd,
    today: Ymd,
    filter: { types?: TransactionType[]; categoryIds?: string[] } = {},
  ): Promise<{ summary: Summary; rows: LedgerRow[] }> {
    const rows = await this.ledger(userId, start, end, filter);
    return { summary: summarize(rows, { currency, start, end, today }), rows };
  }

  /** Same-length previous period (months compare month-to-month). */
  async comparePrevious(
    userId: string,
    currency: string,
    start: Ymd,
    end: Ymd,
    today: Ymd,
  ): Promise<PeriodComparison> {
    const isWholeMonth = start.endsWith('-01') && addDays(end, 1).endsWith('-01');
    const prevStart = isWholeMonth ? addMonths(start, -1) : addDays(start, -(diffDays(start, end) + 1));
    const prevEnd = addDays(start, -1);
    const [cur, prev] = await Promise.all([
      this.summary(userId, currency, start, end, today),
      this.summary(userId, currency, prevStart, prevEnd, today),
    ]);
    return compare(cur.summary, prev.summary);
  }

  async balances(userId: string, currency: string, today: Ymd): Promise<BalanceReport> {
    const accounts = await this.db.account.findMany({ where: { userId, isArchived: false } });
    const result: AccountBalance[] = [];
    const without: string[] = [];

    for (const a of accounts) {
      if (a.openingBalance === null || a.openingBalanceDate === null) {
        without.push(a.name);
        continue;
      }
      const grouped = await this.db.transaction.groupBy({
        by: ['type', 'transferDirection'],
        where: {
          userId,
          accountId: a.id,
          deletedAt: null,
          transactionDate: { gte: a.openingBalanceDate, lte: toDbDate(today) },
        },
        _sum: { amount: true },
      });
      let bal = money(a.openingBalance.toString());
      for (const g of grouped) {
        const amt = money(g._sum.amount?.toString() ?? '0');
        if (
          g.type === 'INCOME' ||
          g.type === 'REFUND' ||
          (g.type === 'TRANSFER' && g.transferDirection === 'IN')
        )
          bal = bal.plus(amt);
        else bal = bal.minus(amt);
      }
      result.push({
        accountId: a.id,
        name: a.name,
        type: a.type,
        currency: a.currency,
        balance: bal,
        asOf: today,
      });
    }

    const [untracked, totals, first] = await Promise.all([
      this.db.transaction.count({ where: { userId, deletedAt: null, accountId: null } }),
      this.db.transaction.groupBy({
        by: ['type'],
        where: { userId, deletedAt: null, currency },
        _sum: { amount: true },
      }),
      this.db.transaction.findFirst({
        where: { userId, deletedAt: null },
        orderBy: { transactionDate: 'asc' },
        select: { transactionDate: true },
      }),
    ]);
    const t = (type: TransactionType) =>
      money(totals.find((x) => x.type === type)?._sum.amount?.toString() ?? '0');

    return {
      accounts: result,
      accountsWithoutOpening: without,
      untrackedCount: untracked,
      netCashFlowSinceStart: t('INCOME').plus(t('REFUND')).minus(t('EXPENSE')),
      firstRecordDate: first ? fromDbDate(first.transactionDate) : null,
    };
  }

  /** Balance of one account at the end of `asOf` (null if no opening balance on/before that date). */
  async accountBalanceAsOf(userId: string, accountId: string, asOf: Ymd): Promise<MoneyValue | null> {
    const a = await this.db.account.findFirst({ where: { id: accountId, userId } });
    if (!a || a.openingBalance === null || a.openingBalanceDate === null) return null;
    const opening = fromDbDate(a.openingBalanceDate);
    if (opening > addDays(asOf, 1)) return null;
    const grouped = await this.db.transaction.groupBy({
      by: ['type', 'transferDirection'],
      where: {
        userId,
        accountId,
        deletedAt: null,
        transactionDate: { gte: a.openingBalanceDate, lte: toDbDate(asOf) },
      },
      _sum: { amount: true },
    });
    let bal = money(a.openingBalance.toString());
    for (const g of grouped) {
      const amt = money(g._sum.amount?.toString() ?? '0');
      if (
        g.type === 'INCOME' ||
        g.type === 'REFUND' ||
        (g.type === 'TRANSFER' && g.transferDirection === 'IN')
      )
        bal = bal.plus(amt);
      else bal = bal.minus(amt);
    }
    return bal;
  }

  /**
   * Opening/closing balance for a report - only when it is reliable: every
   * transaction in the period belongs to an account, and every such account
   * has an opening balance dated on or before the period start.
   */
  async periodBalances(
    userId: string,
    start: Ymd,
    end: Ymd,
  ): Promise<{ opening: MoneyValue | null; closing: MoneyValue | null; note: string }> {
    const unaccounted = await this.db.transaction.count({
      where: {
        userId,
        deletedAt: null,
        accountId: null,
        transactionDate: { gte: toDbDate(start), lte: toDbDate(end) },
      },
    });
    const accounts = await this.db.account.findMany({ where: { userId, isArchived: false } });
    const notAvailable = { opening: null, closing: null };
    if (accounts.length === 0)
      return { ...notAvailable, note: 'Not available - no accounts with opening balances are set up.' };
    if (unaccounted > 0)
      return {
        ...notAvailable,
        note: `Not available - ${unaccounted} transaction(s) in this period are not linked to an account.`,
      };
    if (
      accounts.some(
        (a) =>
          a.openingBalance === null ||
          a.openingBalanceDate === null ||
          fromDbDate(a.openingBalanceDate) > start,
      )
    ) {
      return {
        ...notAvailable,
        note: 'Not available - opening balances are missing or dated after the period start.',
      };
    }
    let opening = ZERO;
    let closing = ZERO;
    for (const a of accounts) {
      opening = opening.plus((await this.accountBalanceAsOf(userId, a.id, addDays(start, -1))) ?? ZERO);
      closing = closing.plus((await this.accountBalanceAsOf(userId, a.id, end)) ?? ZERO);
    }
    return { opening, closing, note: 'Calculated from account opening balances and recorded transactions.' };
  }

  /**
   * Fingerprint of everything that could change a report for this range
   * (including edits and soft deletes): count, last update, amount sum.
   */
  async dataVersion(userId: string, start: Ymd, end: Ymd): Promise<string> {
    const agg = await this.db.transaction.aggregate({
      where: { userId, transactionDate: { gte: toDbDate(start), lte: toDbDate(end) } },
      _count: { _all: true },
      _max: { updatedAt: true },
      _sum: { amount: true },
    });
    const [budgets, recurring] = await Promise.all([
      this.db.budget.aggregate({ where: { userId }, _max: { updatedAt: true }, _count: { _all: true } }),
      this.db.recurringTransaction.aggregate({
        where: { userId },
        _max: { updatedAt: true },
        _count: { _all: true },
      }),
    ]);
    return [
      agg._count._all,
      agg._max.updatedAt?.toISOString() ?? '-',
      agg._sum.amount?.toString() ?? '0',
      budgets._count._all,
      budgets._max.updatedAt?.toISOString() ?? '-',
      recurring._count._all,
      recurring._max.updatedAt?.toISOString() ?? '-',
    ].join('|');
  }

  /** Net spend in a category (or overall when categoryId null) for [start, end]. */
  async spent(
    userId: string,
    currency: string,
    start: Ymd,
    end: Ymd,
    categoryId: string | null,
  ): Promise<MoneyValue> {
    const grouped = await this.db.transaction.groupBy({
      by: ['type'],
      where: {
        userId,
        deletedAt: null,
        currency,
        type: { in: ['EXPENSE', 'REFUND'] },
        transactionDate: { gte: toDbDate(start), lt: toDbDate(addDays(end, 1)) },
        ...(categoryId && { categoryId }),
      },
      _sum: { amount: true },
    });
    const exp = money(grouped.find((g) => g.type === 'EXPENSE')?._sum.amount?.toString() ?? '0');
    const ref = money(grouped.find((g) => g.type === 'REFUND')?._sum.amount?.toString() ?? '0');
    return exp.minus(ref);
  }
}

export { sumMoney, ZERO };
