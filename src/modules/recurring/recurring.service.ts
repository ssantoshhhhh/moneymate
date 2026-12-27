import type { DatabaseClient } from '../../config/database.js';
import type { RecurringTransaction, RecurrenceFrequency } from '../../generated/prisma/client.js';
import { NotFoundError, ValidationError } from '../../shared/errors/app-error.js';
import { fromDbDate, toDbDate, type Ymd } from '../../shared/utils/dates.js';
import { firstOccurrence, nextOccurrence, type ScheduleSpec } from './schedule.js';

export type RecurringRecord = RecurringTransaction & { category: { name: string } | null };

export interface CreateRecurringInput {
  type: 'INCOME' | 'EXPENSE';
  amount: string;
  currency: string;
  description: string;
  categoryId: string | null;
  frequency: RecurrenceFrequency;
  interval?: number;
  anchorDay: number | null;
  startDate: Ymd;
  endDate?: Ymd | null;
  mode?: 'REMIND' | 'AUTO';
  timezone: string;
}

export function specOf(r: RecurringTransaction): ScheduleSpec {
  return {
    frequency: r.frequency,
    interval: r.interval,
    anchorDay: r.anchorDay,
    startDate: fromDbDate(r.startDate),
    endDate: r.endDate ? fromDbDate(r.endDate) : null,
  };
}

/**
 * Recurring schedules. A schedule is never money: only an occurrence that is
 * confirmed (REMIND) or auto-recorded (AUTO) becomes a transaction, with the
 * unique (recurring_id, recurrence_date) guaranteeing at most one per date.
 */
export class RecurringService {
  constructor(private readonly db: DatabaseClient) {}

  async create(userId: string, input: CreateRecurringInput): Promise<RecurringRecord> {
    if (
      input.frequency === 'WEEKLY' &&
      input.anchorDay !== null &&
      (input.anchorDay < 0 || input.anchorDay > 6)
    ) {
      throw new ValidationError('Weekly schedules need a weekday.');
    }
    const spec: ScheduleSpec = {
      frequency: input.frequency,
      interval: input.interval ?? 1,
      anchorDay: input.anchorDay,
      startDate: input.startDate,
      endDate: input.endDate ?? null,
    };
    const next = firstOccurrence(spec);
    return this.db.$transaction(async (tx) => {
      const r = await tx.recurringTransaction.create({
        data: {
          userId,
          type: input.type,
          amount: input.amount,
          currency: input.currency,
          description: input.description,
          categoryId: input.categoryId,
          frequency: input.frequency,
          interval: spec.interval,
          anchorDay: input.anchorDay,
          startDate: toDbDate(input.startDate),
          endDate: input.endDate ? toDbDate(input.endDate) : null,
          nextRunDate: toDbDate(next),
          mode: input.mode ?? 'REMIND',
          timezone: input.timezone,
        },
        include: { category: { select: { name: true } } },
      });
      await tx.auditLog.create({
        data: {
          userId,
          actor: 'USER',
          action: 'CREATE',
          entityType: 'RecurringTransaction',
          entityId: r.id,
          after: { amount: input.amount, frequency: input.frequency, mode: r.mode },
        },
      });
      return r;
    });
  }

  list(userId: string, includeInactive = false): Promise<RecurringRecord[]> {
    return this.db.recurringTransaction.findMany({
      where: { userId, ...(includeInactive ? {} : { status: { in: ['ACTIVE', 'PAUSED'] } }) },
      include: { category: { select: { name: true } } },
      orderBy: [{ status: 'asc' }, { nextRunDate: 'asc' }],
    });
  }

  async get(userId: string, id: string): Promise<RecurringRecord | null> {
    return this.db.recurringTransaction.findFirst({
      where: { id, userId },
      include: { category: { select: { name: true } } },
    });
  }

  /** Find by (partial) description or list position (1-based, as shown in /recurring). */
  async find(userId: string, ref: string): Promise<RecurringRecord | null> {
    const list = await this.list(userId);
    const n = Number(ref);
    if (Number.isInteger(n) && n >= 1 && n <= list.length) return list[n - 1]!;
    const q = ref.trim().toLowerCase();
    return (
      list.find((r) => r.description.toLowerCase() === q) ??
      list.find((r) => r.description.toLowerCase().includes(q)) ??
      null
    );
  }

  async setStatus(
    userId: string,
    id: string,
    status: 'ACTIVE' | 'PAUSED' | 'CANCELLED',
    today: Ymd,
  ): Promise<RecurringRecord> {
    const r = await this.get(userId, id);
    if (!r) throw new NotFoundError('Recurring transaction not found');
    let nextRunDate = r.nextRunDate;
    if (status === 'ACTIVE' && r.status === 'PAUSED' && r.nextRunDate && fromDbDate(r.nextRunDate) < today) {
      // Resuming does not back-fill paused occurrences.
      let d: Ymd | null = fromDbDate(r.nextRunDate);
      while (d && d < today) d = nextOccurrence(specOf(r), d);
      nextRunDate = d ? toDbDate(d) : null;
    }
    return this.db.$transaction(async (tx) => {
      const updated = await tx.recurringTransaction.update({
        where: { id: r.id },
        data: { status, nextRunDate },
        include: { category: { select: { name: true } } },
      });
      await tx.auditLog.create({
        data: {
          userId,
          actor: 'USER',
          action: status === 'CANCELLED' ? 'DELETE' : 'UPDATE',
          entityType: 'RecurringTransaction',
          entityId: r.id,
          before: { status: r.status },
          after: { status },
        },
      });
      return updated;
    });
  }

  /** Active schedules whose next run is on/before the latest possible "today" (UTC+14). */
  dueCandidates(latestToday: Ymd, limit = 500): Promise<RecurringRecord[]> {
    return this.db.recurringTransaction.findMany({
      where: { status: 'ACTIVE', nextRunDate: { lte: toDbDate(latestToday) } },
      include: { category: { select: { name: true } } },
      take: limit,
      orderBy: { nextRunDate: 'asc' },
    });
  }

  upcomingCandidates(latestToday: Ymd, horizonDays: number): Promise<RecurringRecord[]> {
    const horizon = new Date(toDbDate(latestToday).getTime() + horizonDays * 86_400_000);
    return this.db.recurringTransaction.findMany({
      where: { status: 'ACTIVE', remindDaysBefore: { gt: 0 }, nextRunDate: { lte: horizon } },
      include: { category: { select: { name: true } } },
    });
  }

  /**
   * Advance next_run_date from `from` (compare-and-set: a concurrent run that
   * already advanced it makes this a no-op). Returns false if we lost the race.
   */
  async advance(id: string, from: Ymd, to: Ymd | null, lastRun: Ymd): Promise<boolean> {
    const res = await this.db.recurringTransaction.updateMany({
      where: { id, nextRunDate: toDbDate(from), status: 'ACTIVE' },
      data: {
        nextRunDate: to ? toDbDate(to) : null,
        lastRunDate: toDbDate(lastRun),
        ...(to === null && { status: 'COMPLETED' }),
      },
    });
    return res.count === 1;
  }
}
