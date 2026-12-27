import { randomUUID } from 'node:crypto';
import type { DatabaseClient } from '../../config/database.js';
import type {
  PaymentMethod,
  Prisma,
  Transaction,
  TransactionSource,
  TransactionType,
} from '../../generated/prisma/client.js';
import { NotFoundError } from '../../shared/errors/app-error.js';
import { fromDbDate, toDbDate, type Ymd } from '../../shared/utils/dates.js';
import { isUniqueViolation } from '../whatsapp/message.repository.js';

export interface TransactionDraft {
  type: TransactionType;
  /** Positive decimal string. */
  amount: string;
  currency: string;
  categoryId: string | null;
  categoryName: string | null;
  description: string | null;
  merchant: string | null;
  paymentMethod: PaymentMethod | null;
  date: Ymd;
  time: string | null;
  accountId: string | null;
  /** Transfers only: destination account (IN leg). */
  toAccountId: string | null;
  refundOfId: string | null;
}

export interface TransactionView {
  id: string;
  type: TransactionType;
  amount: string;
  currency: string;
  category: string | null;
  description: string | null;
  merchant: string | null;
  paymentMethod: PaymentMethod | null;
  date: Ymd;
  time: string | null;
  source: TransactionSource;
  accountId: string | null;
  accountName: string | null;
  transferGroupId: string | null;
  transferDirection: 'OUT' | 'IN' | null;
  sourceMessageId: string | null;
  createdAt: Date;
}

export interface CreateContext {
  userId: string;
  timezone: string;
  source: TransactionSource;
  sourceMessageId: string | null;
  recurringId?: string | null;
  recurrenceDate?: Ymd | null;
  actor?: 'USER' | 'SYSTEM' | 'SCHEDULER';
  meta?: Record<string, string>;
}

const include = { category: { select: { name: true } }, account: { select: { name: true } } } as const;
type Row = Transaction & { category: { name: string } | null; account: { name: string } | null };

export function toView(t: Row): TransactionView {
  return {
    id: t.id,
    type: t.type,
    amount: t.amount.toString(),
    currency: t.currency,
    category: t.category?.name ?? null,
    description: t.description,
    merchant: t.merchant,
    paymentMethod: t.paymentMethod,
    date: fromDbDate(t.transactionDate),
    time: t.transactionTime ? t.transactionTime.toISOString().slice(11, 16) : null,
    source: t.source,
    accountId: t.accountId,
    accountName: t.account?.name ?? null,
    transferGroupId: t.transferGroupId,
    transferDirection: t.transferDirection,
    sourceMessageId: t.sourceMessageId,
    createdAt: t.createdAt,
  };
}

function snapshot(t: Transaction): Prisma.InputJsonValue {
  return {
    type: t.type,
    amount: t.amount.toString(),
    currency: t.currency,
    categoryId: t.categoryId,
    description: t.description,
    merchant: t.merchant,
    date: fromDbDate(t.transactionDate),
    accountId: t.accountId,
    deletedAt: t.deletedAt?.toISOString() ?? null,
  };
}

/**
 * The ledger. All reads/writes are scoped by userId; every mutation writes an
 * audit-log row in the same DB transaction; creation is idempotent per
 * (source message, position) and per (recurring schedule, date).
 */
export class TransactionService {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Records one or more drafts atomically. Re-running with the same
   * sourceMessageId returns the already-created rows instead of duplicating.
   */
  async createMany(ctx: CreateContext, drafts: TransactionDraft[]): Promise<TransactionView[]> {
    if (ctx.sourceMessageId) {
      const existing = await this.db.transaction.findMany({
        where: { userId: ctx.userId, sourceMessageId: ctx.sourceMessageId },
        include,
        orderBy: { sourceIndex: 'asc' },
      });
      if (existing.length > 0) return existing.map(toView);
    }
    if (ctx.recurringId && ctx.recurrenceDate) {
      const existing = await this.db.transaction.findFirst({
        where: {
          userId: ctx.userId,
          recurringId: ctx.recurringId,
          recurrenceDate: toDbDate(ctx.recurrenceDate),
        },
        include,
      });
      if (existing) return [toView(existing)];
    }

    try {
      const ids = await this.db.$transaction(async (tx) => {
        const created: string[] = [];
        let index = 0;
        for (const d of drafts) {
          const base = {
            userId: ctx.userId,
            currency: d.currency,
            amount: d.amount,
            description: d.description,
            merchant: d.merchant,
            paymentMethod: d.paymentMethod,
            transactionDate: toDbDate(d.date),
            transactionTime: d.time ? new Date(`1970-01-01T${d.time}:00Z`) : null,
            timezone: ctx.timezone,
            source: ctx.source,
            sourceMessageId: ctx.sourceMessageId,
            recurringId: ctx.recurringId ?? null,
            recurrenceDate: ctx.recurrenceDate ? toDbDate(ctx.recurrenceDate) : null,
          };
          const legs: Prisma.TransactionUncheckedCreateInput[] = [];
          if (d.type === 'TRANSFER') {
            const group = randomUUID();
            legs.push({
              ...base,
              type: 'TRANSFER',
              accountId: d.accountId,
              transferGroupId: group,
              transferDirection: 'OUT',
              sourceIndex: ctx.sourceMessageId ? index++ : null,
            });
            if (d.toAccountId) {
              legs.push({
                ...base,
                type: 'TRANSFER',
                accountId: d.toAccountId,
                transferGroupId: group,
                transferDirection: 'IN',
                sourceIndex: ctx.sourceMessageId ? index++ : null,
              });
            }
          } else {
            legs.push({
              ...base,
              type: d.type,
              accountId: d.accountId,
              categoryId: d.categoryId,
              refundOfId: d.refundOfId,
              sourceIndex: ctx.sourceMessageId ? index++ : null,
            });
          }
          for (const data of legs) {
            const t = await tx.transaction.create({ data });
            created.push(t.id);
            await tx.auditLog.create({
              data: {
                userId: ctx.userId,
                actor: ctx.actor ?? 'USER',
                action: 'CREATE',
                entityType: 'Transaction',
                entityId: t.id,
                after: { ...(snapshot(t) as object), ...(ctx.meta && { meta: ctx.meta }) },
                sourceMessageId: ctx.sourceMessageId,
              },
            });
          }
        }
        return created;
      });
      const rows = await this.db.transaction.findMany({
        where: { id: { in: ids } },
        include,
        orderBy: { sourceIndex: 'asc' },
      });
      return rows.map(toView);
    } catch (err) {
      // Lost a race with a concurrent identical insert - return the winner's rows.
      if (isUniqueViolation(err)) {
        const where = ctx.sourceMessageId
          ? { userId: ctx.userId, sourceMessageId: ctx.sourceMessageId }
          : {
              userId: ctx.userId,
              recurringId: ctx.recurringId ?? null,
              recurrenceDate: ctx.recurrenceDate ? toDbDate(ctx.recurrenceDate) : null,
            };
        return (await this.db.transaction.findMany({ where, include })).map(toView);
      }
      throw err;
    }
  }

  async get(userId: string, id: string): Promise<TransactionView | null> {
    const t = await this.db.transaction.findFirst({ where: { id, userId, deletedAt: null }, include });
    return t ? toView(t) : null;
  }

  /** The most recently created, non-deleted record and its siblings from the same message / transfer. */
  async lastGroup(userId: string): Promise<TransactionView[]> {
    const last = await this.db.transaction.findFirst({
      where: { userId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include,
    });
    if (!last) return [];
    if (last.sourceMessageId) {
      const rows = await this.db.transaction.findMany({
        where: { userId, deletedAt: null, sourceMessageId: last.sourceMessageId },
        include,
        orderBy: { sourceIndex: 'asc' },
      });
      return rows.map(toView);
    }
    if (last.transferGroupId) {
      return (
        await this.db.transaction.findMany({
          where: { userId, deletedAt: null, transferGroupId: last.transferGroupId },
          include,
        })
      ).map(toView);
    }
    return [toView(last)];
  }

  async bySourceMessage(userId: string, sourceMessageId: string): Promise<TransactionView[]> {
    return (
      await this.db.transaction.findMany({
        where: { userId, sourceMessageId, deletedAt: null },
        include,
        orderBy: { sourceIndex: 'asc' },
      })
    ).map(toView);
  }

  /** Most recent transaction whose description, merchant or category matches the text. */
  async findByText(userId: string, text: string): Promise<TransactionView | null> {
    const q = text.trim();
    if (!q) return null;
    const t = await this.db.transaction.findFirst({
      where: {
        userId,
        deletedAt: null,
        OR: [
          { description: { contains: q, mode: 'insensitive' } },
          { merchant: { contains: q, mode: 'insensitive' } },
          { category: { name: { equals: q, mode: 'insensitive' } } },
        ],
      },
      orderBy: { createdAt: 'desc' },
      include,
    });
    return t ? toView(t) : null;
  }

  async recent(
    userId: string,
    opts: {
      limit: number;
      type?: TransactionType | null;
      categoryId?: string | null;
      start?: Ymd;
      end?: Ymd;
    },
  ): Promise<TransactionView[]> {
    const rows = await this.db.transaction.findMany({
      where: {
        userId,
        deletedAt: null,
        ...(opts.type && { type: opts.type }),
        ...(opts.categoryId && { categoryId: opts.categoryId }),
        ...((opts.start || opts.end) && {
          transactionDate: {
            ...(opts.start && { gte: toDbDate(opts.start) }),
            ...(opts.end && { lte: toDbDate(opts.end) }),
          },
        }),
        // Show a transfer once (its OUT leg). Note: NOT {transferDirection:'IN'}
        // would also drop NULLs (SQL three-valued logic), i.e. every non-transfer.
        OR: [{ transferDirection: null }, { transferDirection: 'OUT' }],
      },
      orderBy: [{ transactionDate: 'desc' }, { createdAt: 'desc' }],
      take: opts.limit,
      include,
    });
    return rows.map(toView);
  }

  /** Possible duplicates: same type/amount/date created in the last few minutes. */
  async nearDuplicates(
    userId: string,
    draft: Pick<TransactionDraft, 'type' | 'amount' | 'date' | 'categoryId'>,
    windowMs = 5 * 60_000,
  ): Promise<number> {
    return this.db.transaction.count({
      where: {
        userId,
        deletedAt: null,
        type: draft.type,
        amount: draft.amount,
        transactionDate: toDbDate(draft.date),
        ...(draft.categoryId && { categoryId: draft.categoryId }),
        createdAt: { gte: new Date(Date.now() - windowMs) },
      },
    });
  }

  async softDelete(userId: string, ids: string[], sourceMessageId: string | null): Promise<number> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.transaction.findMany({ where: { userId, id: { in: ids }, deletedAt: null } });
      // Deleting one leg of a transfer deletes both.
      const groups = rows.map((r) => r.transferGroupId).filter((g): g is string => Boolean(g));
      const legs = groups.length
        ? await tx.transaction.findMany({
            where: { userId, transferGroupId: { in: groups }, deletedAt: null },
          })
        : [];
      const all = new Map([...rows, ...legs].map((r) => [r.id, r]));
      const now = new Date();
      for (const r of all.values()) {
        await tx.transaction.update({ where: { id: r.id }, data: { deletedAt: now } });
        await tx.auditLog.create({
          data: {
            userId,
            actor: 'USER',
            action: 'DELETE',
            entityType: 'Transaction',
            entityId: r.id,
            before: snapshot(r),
            after: { deletedAt: now.toISOString() },
            sourceMessageId,
          },
        });
      }
      return all.size;
    });
  }

  async update(
    userId: string,
    id: string,
    changes: { amount?: string; categoryId?: string; date?: Ymd; description?: string },
    sourceMessageId: string | null,
  ): Promise<TransactionView> {
    return this.db.$transaction(async (tx) => {
      const before = await tx.transaction.findFirst({ where: { id, userId, deletedAt: null } });
      if (!before) throw new NotFoundError('Transaction not found');
      const data: Prisma.TransactionUncheckedUpdateInput = {
        ...(changes.amount !== undefined && { amount: changes.amount }),
        ...(changes.categoryId !== undefined &&
          before.type !== 'TRANSFER' && { categoryId: changes.categoryId }),
        ...(changes.date !== undefined && { transactionDate: toDbDate(changes.date) }),
        ...(changes.description !== undefined && { description: changes.description }),
      };
      const targets =
        before.transferGroupId && (changes.amount !== undefined || changes.date !== undefined)
          ? await tx.transaction.findMany({
              where: { userId, transferGroupId: before.transferGroupId, deletedAt: null },
            })
          : [before];
      let result: Row | null = null;
      for (const t of targets) {
        const after = await tx.transaction.update({ where: { id: t.id }, data, include });
        await tx.auditLog.create({
          data: {
            userId,
            actor: 'USER',
            action: 'UPDATE',
            entityType: 'Transaction',
            entityId: t.id,
            before: snapshot(t),
            after: snapshot(after),
            sourceMessageId,
          },
        });
        if (t.id === id) result = after;
      }
      return toView(result!);
    });
  }
}
