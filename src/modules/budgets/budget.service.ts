import type { DatabaseClient } from '../../config/database.js';
import type { Budget } from '../../generated/prisma/client.js';
import {
  endOfMonth,
  fromDbDate,
  monthLabel,
  startOfMonth,
  toDbDate,
  type Ymd,
} from '../../shared/utils/dates.js';
import { formatMoney, formatPercent, money, ratio, ZERO, type MoneyValue } from '../../shared/utils/money.js';
import type { FinanceService } from '../finance/finance.service.js';
import type { NotificationLogService } from '../notifications/notification-log.js';

export const ALERT_THRESHOLDS = [50, 80, 100] as const;

export interface BudgetStatus {
  budgetId: string;
  categoryId: string | null;
  category: string;
  amount: MoneyValue;
  spent: MoneyValue;
  remaining: MoneyValue;
  utilisation: MoneyValue | null;
  status: 'On track' | 'Near limit' | 'Exceeded';
}

export interface BudgetAlert {
  budgetId: string;
  threshold: number;
  text: string;
  templateParams: string[];
  /** notification_logs rows claimed for this alert; complete them after sending. */
  logIds: string[];
}

export function budgetState(utilisation: MoneyValue | null): BudgetStatus['status'] {
  if (utilisation === null) return 'On track';
  if (utilisation.gt(1)) return 'Exceeded';
  if (utilisation.gte(0.8)) return 'Near limit';
  return 'On track';
}

/**
 * Monthly budgets, effective-dated: changing a budget closes the previous row
 * at the start of the current month so historical reports keep the budget
 * that was in force.
 */
export class BudgetService {
  constructor(
    private readonly db: DatabaseClient,
    private readonly finance: FinanceService,
    private readonly notifications: NotificationLogService,
  ) {}

  async set(
    userId: string,
    categoryId: string | null,
    amount: string,
    currency: string,
    today: Ymd,
  ): Promise<Budget> {
    const month = toDbDate(startOfMonth(today));
    return this.db.$transaction(async (tx) => {
      const open = await tx.budget.findFirst({
        where: { userId, categoryId, period: 'MONTHLY', effectiveTo: null },
      });
      let result: Budget;
      if (open && open.effectiveFrom.getTime() >= month.getTime()) {
        result = await tx.budget.update({ where: { id: open.id }, data: { amount, currency } });
      } else {
        if (open) await tx.budget.update({ where: { id: open.id }, data: { effectiveTo: month } });
        result = await tx.budget.create({
          data: { userId, categoryId, amount, currency, effectiveFrom: month },
        });
      }
      await tx.auditLog.create({
        data: {
          userId,
          actor: 'USER',
          action: open ? 'UPDATE' : 'CREATE',
          entityType: 'Budget',
          entityId: result.id,
          ...(open && { before: { amount: open.amount.toString() } }),
          after: { amount, categoryId },
        },
      });
      return result;
    });
  }

  async remove(userId: string, categoryId: string | null, today: Ymd): Promise<boolean> {
    const month = toDbDate(startOfMonth(today));
    return this.db.$transaction(async (tx) => {
      const open = await tx.budget.findFirst({ where: { userId, categoryId, effectiveTo: null } });
      if (!open) return false;
      if (open.effectiveFrom.getTime() >= month.getTime()) await tx.budget.delete({ where: { id: open.id } });
      else await tx.budget.update({ where: { id: open.id }, data: { effectiveTo: month } });
      await tx.auditLog.create({
        data: {
          userId,
          actor: 'USER',
          action: 'DELETE',
          entityType: 'Budget',
          entityId: open.id,
          before: { amount: open.amount.toString(), categoryId },
        },
      });
      return true;
    });
  }

  /** Budgets in force during the month containing `date`. */
  async forMonth(userId: string, date: Ymd): Promise<(Budget & { category: { name: string } | null })[]> {
    const ms = toDbDate(startOfMonth(date));
    return this.db.budget.findMany({
      where: { userId, effectiveFrom: { lte: ms }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: ms } }] },
      include: { category: { select: { name: true } } },
      orderBy: [{ categoryId: 'asc' }],
    });
  }

  async status(userId: string, currency: string, date: Ymd): Promise<BudgetStatus[]> {
    const budgets = await this.forMonth(userId, date);
    const start = startOfMonth(date);
    const end = endOfMonth(date);
    const out: BudgetStatus[] = [];
    for (const b of budgets) {
      const spent = await this.finance.spent(userId, currency, start, end, b.categoryId);
      const amount = money(b.amount.toString());
      const utilisation = ratio(spent, amount);
      out.push({
        budgetId: b.id,
        categoryId: b.categoryId,
        category: b.category?.name ?? 'Overall',
        amount,
        spent,
        remaining: amount.minus(spent),
        utilisation,
        status: budgetState(utilisation),
      });
    }
    // Overall first, then by utilisation
    return out.sort((a, b) =>
      a.categoryId === null
        ? -1
        : b.categoryId === null
          ? 1
          : (b.utilisation ?? ZERO).comparedTo(a.utilisation ?? ZERO),
    );
  }

  /**
   * New threshold crossings for the current month. Each (budget, month,
   * threshold) is claimed in notification_logs, so an alert is produced at
   * most once even across retries and parallel workers. When several
   * thresholds are crossed at once only the highest is returned (all are
   * claimed).
   */
  async newAlerts(
    userId: string,
    currency: string,
    today: Ymd,
    categoryIds?: (string | null)[],
  ): Promise<BudgetAlert[]> {
    const statuses = await this.status(userId, currency, today);
    const relevant = categoryIds
      ? statuses.filter((s) => s.categoryId === null || categoryIds.includes(s.categoryId))
      : statuses;
    const month = today.slice(0, 7);
    const alerts: BudgetAlert[] = [];
    for (const s of relevant) {
      if (s.utilisation === null) continue;
      const pct = s.utilisation.times(100);
      let highest: number | null = null;
      const logIds: string[] = [];
      for (const th of ALERT_THRESHOLDS) {
        if (pct.gte(th)) {
          const claimed = await this.notifications.claim(
            userId,
            'BUDGET_ALERT',
            `budget:${s.budgetId}:${month}:${th}`,
          );
          if (claimed) {
            logIds.push(claimed);
            highest = th;
          }
        }
      }
      if (highest !== null) {
        const label = s.categoryId === null ? 'overall monthly' : s.category;
        const icon = highest >= 100 ? '🚨' : highest >= 80 ? '⚠️' : '📊';
        const text =
          highest >= 100
            ? `${icon} You've exceeded your ${label} budget for ${monthLabel(today)}: ${formatMoney(s.spent, currency)} spent of ${formatMoney(s.amount, currency)} (${formatPercent(s.utilisation)}).`
            : `${icon} You've used ${formatPercent(s.utilisation)} of your ${label} budget for ${monthLabel(today)}: ${formatMoney(s.spent, currency)} of ${formatMoney(s.amount, currency)}. ${formatMoney(s.remaining, currency)} left.`;
        alerts.push({
          budgetId: s.budgetId,
          threshold: highest,
          text,
          templateParams: [
            label,
            formatPercent(s.utilisation),
            formatMoney(s.spent, currency),
            formatMoney(s.amount, currency),
          ],
          logIds,
        });
      }
    }
    return alerts;
  }

  static effectiveFrom(b: Budget): Ymd {
    return fromDbDate(b.effectiveFrom);
  }
}
