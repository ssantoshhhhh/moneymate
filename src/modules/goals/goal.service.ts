import type { DatabaseClient } from '../../config/database.js';
import type { SavingsGoal } from '../../generated/prisma/client.js';
import { ConflictError, NotFoundError, ValidationError } from '../../shared/errors/app-error.js';
import { diffDays, fromDbDate, toDbDate, type Ymd } from '../../shared/utils/dates.js';
import { money, Money, ratio, ZERO, type MoneyValue } from '../../shared/utils/money.js';

export const MILESTONES = [25, 50, 75, 100] as const;

export interface GoalProgress {
  goal: SavingsGoal;
  target: MoneyValue;
  saved: MoneyValue;
  remaining: MoneyValue;
  progress: MoneyValue;
  /** Needed per month to finish on time (null without a target date or when done). */
  monthlyNeeded: MoneyValue | null;
  daysLeft: number | null;
}

export function progressOf(goal: SavingsGoal, today: Ymd): GoalProgress {
  const target = money(goal.targetAmount.toString());
  const saved = money(goal.currentAmount.toString());
  const remaining = Money.max(target.minus(saved), ZERO);
  const daysLeft = goal.targetDate ? diffDays(today, fromDbDate(goal.targetDate)) : null;
  const months = daysLeft !== null ? Math.max(daysLeft / 30.4375, 0) : null;
  return {
    goal,
    target,
    saved,
    remaining,
    progress: ratio(saved, target) ?? ZERO,
    monthlyNeeded:
      months !== null && remaining.gt(0) ? (months < 1 ? remaining : remaining.div(Math.ceil(months))) : null,
    daysLeft,
  };
}

/**
 * Savings goals. Progress comes only from explicit contributions - MoneyMate
 * never assumes unspent income was saved.
 */
export class GoalService {
  constructor(private readonly db: DatabaseClient) {}

  async create(
    userId: string,
    input: { name: string; target: string; currency: string; targetDate: Ymd | null },
    today: Ymd,
  ): Promise<SavingsGoal> {
    const name = input.name.trim().replace(/\s+/g, ' ').slice(0, 60);
    if (name.length < 2)
      throw new ValidationError('Please give the goal a name, e.g. "Save 10000 for a laptop".');
    if (input.targetDate && input.targetDate <= today)
      throw new ValidationError('The target date must be in the future.');
    const dup = await this.db.savingsGoal.findFirst({
      where: { userId, name: { equals: name, mode: 'insensitive' }, status: { not: 'CANCELLED' } },
    });
    if (dup) throw new ConflictError(`You already have a goal called "${dup.name}".`);
    return this.db.$transaction(async (tx) => {
      const g = await tx.savingsGoal.create({
        data: {
          userId,
          name,
          targetAmount: input.target,
          currency: input.currency,
          targetDate: input.targetDate ? toDbDate(input.targetDate) : null,
        },
      });
      await tx.auditLog.create({
        data: {
          userId,
          actor: 'USER',
          action: 'CREATE',
          entityType: 'SavingsGoal',
          entityId: g.id,
          after: { name, target: input.target },
        },
      });
      return g;
    });
  }

  list(userId: string, includeClosed = false): Promise<SavingsGoal[]> {
    return this.db.savingsGoal.findMany({
      where: { userId, ...(includeClosed ? {} : { status: { not: 'CANCELLED' } }) },
      orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
    });
  }

  /** Resolve a goal by name; with no name, the only active goal. */
  async resolve(userId: string, name: string | null): Promise<SavingsGoal | 'ambiguous' | null> {
    const active = await this.db.savingsGoal.findMany({ where: { userId, status: 'ACTIVE' } });
    if (!name) return active.length === 1 ? active[0]! : active.length === 0 ? null : 'ambiguous';
    const q = name.trim().toLowerCase();
    return (
      active.find((g) => g.name.toLowerCase() === q) ??
      active.find((g) => g.name.toLowerCase().includes(q) || q.includes(g.name.toLowerCase())) ??
      null
    );
  }

  /**
   * Adds (or with a negative amount, withdraws) money and returns any newly
   * reached milestone. Contribution + running total + milestone update are one
   * DB transaction.
   */
  async contribute(
    userId: string,
    goalId: string,
    amount: string,
    on: Ymd,
    sourceMessageId: string | null,
  ): Promise<{ goal: SavingsGoal; milestone: number | null }> {
    return this.db.$transaction(async (tx) => {
      const goal = await tx.savingsGoal.findFirst({ where: { id: goalId, userId } });
      if (!goal) throw new NotFoundError('Goal not found');
      const newTotal = money(goal.currentAmount.toString()).plus(amount);
      if (newTotal.lt(0)) throw new ValidationError('That would take the goal below zero.');
      const pct = ratio(newTotal, money(goal.targetAmount.toString()))!.times(100);
      const reached = [...MILESTONES].reverse().find((m) => pct.gte(m) && m > goal.lastMilestonePct) ?? null;

      await tx.savingsGoalContribution.create({
        data: { goalId, userId, amount, contributedOn: toDbDate(on), sourceMessageId },
      });
      const updated = await tx.savingsGoal.update({
        where: { id: goalId },
        data: {
          currentAmount: newTotal.toFixed(4),
          ...(reached !== null && { lastMilestonePct: reached }),
          ...(pct.gte(100) && goal.status === 'ACTIVE' && { status: 'ACHIEVED', achievedAt: new Date() }),
        },
      });
      await tx.auditLog.create({
        data: {
          userId,
          actor: 'USER',
          action: 'UPDATE',
          entityType: 'SavingsGoal',
          entityId: goalId,
          before: { saved: goal.currentAmount.toString() },
          after: { saved: newTotal.toFixed(2), contribution: amount },
          sourceMessageId,
        },
      });
      return { goal: updated, milestone: reached };
    });
  }

  async cancel(userId: string, goalId: string): Promise<void> {
    const res = await this.db.savingsGoal.updateMany({
      where: { id: goalId, userId },
      data: { status: 'CANCELLED' },
    });
    if (res.count !== 1) throw new NotFoundError('Goal not found');
  }
}
