import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabaseClient, type DatabaseClient } from '../../src/config/database.js';

/**
 * Verifies the hand-written database invariants in the init migration.
 * Requires a migrated PostgreSQL database:
 *
 *   TEST_DATABASE_URL=postgresql://... npx prisma migrate deploy
 *   TEST_DATABASE_URL=postgresql://... npm run test:integration
 *
 * Skipped automatically when TEST_DATABASE_URL is not set.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)('database invariants (PostgreSQL)', () => {
  let db: DatabaseClient;
  let alice: string;
  let bob: string;
  let foodId: string;
  let salaryId: string;

  const day = new Date('2026-12-26');

  const newUser = async () => {
    const n = Math.floor(Math.random() * 1e9)
      .toString()
      .padStart(9, '0');
    const u = await db.user.create({ data: { waId: `91${n}${Date.now() % 1000}`, phoneNumber: `+91${n}0` } });
    return u.id;
  };

  const expense = (userId: string, extra: Record<string, unknown> = {}) => ({
    userId,
    type: 'EXPENSE' as const,
    amount: '200.00',
    currency: 'INR',
    transactionDate: day,
    timezone: 'Asia/Kolkata',
    source: 'TEXT' as const,
    ...extra,
  });

  beforeAll(async () => {
    db = createDatabaseClient({ url: url!, poolMax: 2 });
    alice = await newUser();
    bob = await newUser();
    const food = await db.category.create({
      data: { userId: alice, name: `Food-${randomUUID()}`, kind: 'EXPENSE' },
    });
    const salary = await db.category.create({
      data: { userId: alice, name: `Salary-${randomUUID()}`, kind: 'INCOME' },
    });
    foodId = food.id;
    salaryId = salary.id;
  });

  afterAll(async () => {
    await db.user.deleteMany({ where: { id: { in: [alice, bob] } } });
    await db.$disconnect();
  });

  it('accepts a valid expense', async () => {
    const tx = await db.transaction.create({ data: expense(alice, { categoryId: foodId }) });
    expect(tx.amount.toString()).toBe('200');
  });

  it('rejects zero / negative amounts', async () => {
    await expect(db.transaction.create({ data: expense(alice, { amount: '0' }) })).rejects.toThrow();
    await expect(db.transaction.create({ data: expense(alice, { amount: '-5' }) })).rejects.toThrow();
  });

  it('rejects a TRANSFER without group id / direction and a non-transfer with them', async () => {
    await expect(db.transaction.create({ data: expense(alice, { type: 'TRANSFER' }) })).rejects.toThrow();
    await expect(
      db.transaction.create({
        data: expense(alice, { transferGroupId: randomUUID(), transferDirection: 'OUT' }),
      }),
    ).rejects.toThrow();
  });

  it('allows exactly one OUT and one IN leg per transfer group', async () => {
    const g = randomUUID();
    const leg = (dir: 'OUT' | 'IN') =>
      expense(alice, { type: 'TRANSFER', transferGroupId: g, transferDirection: dir });
    await db.transaction.create({ data: leg('OUT') });
    await db.transaction.create({ data: leg('IN') });
    await expect(db.transaction.create({ data: leg('OUT') })).rejects.toThrow();
  });

  it("blocks referencing another user's category or account", async () => {
    await expect(db.transaction.create({ data: expense(bob, { categoryId: foodId }) })).rejects.toThrow(
      /not visible to user/,
    );
    const acct = await db.account.create({ data: { userId: alice, name: 'Cash', type: 'CASH' } });
    await expect(db.transaction.create({ data: expense(bob, { accountId: acct.id }) })).rejects.toThrow(
      /does not belong to user/,
    );
  });

  it('blocks category kind that does not match the transaction type', async () => {
    await expect(db.transaction.create({ data: expense(alice, { categoryId: salaryId }) })).rejects.toThrow(
      /incompatible/,
    );
  });

  it('enforces message-level idempotency (source_message_id, source_index)', async () => {
    const msg = await db.whatsAppMessage.create({
      data: {
        userId: alice,
        waMessageId: `wamid.${randomUUID()}`,
        peerWaId: '919876543210',
        direction: 'INBOUND',
        type: 'TEXT',
        status: 'RECEIVED',
      },
    });
    await db.transaction.create({ data: expense(alice, { sourceMessageId: msg.id, sourceIndex: 0 }) });
    await expect(
      db.transaction.create({ data: expense(alice, { sourceMessageId: msg.id, sourceIndex: 0 }) }),
    ).rejects.toThrow();
  });

  it('allows only one open budget per category', async () => {
    const b = { userId: alice, categoryId: foodId, amount: '5000', currency: 'INR', effectiveFrom: day };
    await db.budget.create({ data: b });
    await expect(db.budget.create({ data: b })).rejects.toThrow();
  });

  it("blocks budgets on another user's category or on an income category", async () => {
    const b = { amount: '1000', currency: 'INR', effectiveFrom: day };
    await expect(db.budget.create({ data: { ...b, userId: bob, categoryId: foodId } })).rejects.toThrow(
      /not visible to user/,
    );
    await expect(db.budget.create({ data: { ...b, userId: alice, categoryId: salaryId } })).rejects.toThrow(
      /expense categories/,
    );
  });

  it("blocks recurring schedules on another user's account", async () => {
    const acct = await db.account.create({
      data: { userId: alice, name: `Bank-${randomUUID()}`, type: 'BANK' },
    });
    await expect(
      db.recurringTransaction.create({
        data: {
          userId: bob,
          accountId: acct.id,
          type: 'EXPENSE',
          amount: '15000',
          currency: 'INR',
          description: 'Rent',
          frequency: 'MONTHLY',
          anchorDay: 1,
          startDate: day,
          timezone: 'Asia/Kolkata',
        },
      }),
    ).rejects.toThrow(/does not belong to user/);
  });

  it("blocks contributions to another user's goal", async () => {
    const goal = await db.savingsGoal.create({
      data: { userId: alice, name: `Laptop-${randomUUID()}`, targetAmount: '10000', currency: 'INR' },
    });
    await expect(
      db.savingsGoalContribution.create({
        data: { goalId: goal.id, userId: bob, amount: '500', contributedOn: day },
      }),
    ).rejects.toThrow(/does not belong to user/);
    await db.savingsGoalContribution.create({
      data: { goalId: goal.id, userId: alice, amount: '500', contributedOn: day },
    });
  });

  it('makes audit logs append-only', async () => {
    const log = await db.auditLog.create({
      data: {
        userId: alice,
        actor: 'USER',
        action: 'CREATE',
        entityType: 'Transaction',
        entityId: randomUUID(),
      },
    });
    await expect(db.auditLog.update({ where: { id: log.id }, data: { entityType: 'X' } })).rejects.toThrow(
      /append-only/,
    );
  });

  it('cascades user deletion to all owned data', async () => {
    const carol = await newUser();
    await db.transaction.create({ data: expense(carol) });
    await db.user.delete({ where: { id: carol } });
    expect(await db.transaction.count({ where: { userId: carol } })).toBe(0);
  });
});
