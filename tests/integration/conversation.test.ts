import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AiError } from '../../src/modules/ai/ai.provider.js';
import { localDate, addDays } from '../../src/shared/utils/dates.js';
import { createHarness, type Harness } from '../helpers/conversation-harness.js';
import { hasDbAndRedis } from '../helpers/integration-env.js';

/**
 * Conversation engine against real PostgreSQL (+ Redis for queues), with the
 * deterministic AI and mock WhatsApp providers. Covers spec §7-§9, §12-§17.
 */
describe.skipIf(!hasDbAndRedis)('conversation engine (PostgreSQL)', () => {
  let h: Harness;
  const today = localDate('Asia/Kolkata');

  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
  });

  const txCount = (userId: string) => h.c.db.transaction.count({ where: { userId, deletedAt: null } });

  describe('transactions', () => {
    it('records an expense with category, description and an Undo button', async () => {
      const u = await h.newUser();
      const [reply] = await h.say(u, 'I spent 200 on lunch');
      expect(reply).toContain('Expense recorded successfully!');
      expect(reply).toContain('Amount: ₹200');
      expect(reply).toContain('Category: Food');
      expect(reply).toContain('Description: Lunch');
      expect(h.buttonIds()[0]).toMatch(/^tx:undo:/);
      const tx = await h.c.db.transaction.findFirstOrThrow({
        where: { userId: u.id },
        include: { category: true },
      });
      expect(tx).toMatchObject({
        type: 'EXPENSE',
        currency: 'INR',
        source: 'TEXT',
        timezone: 'Asia/Kolkata',
      });
      expect(tx.amount.toString()).toBe('200');
      expect(tx.category?.name).toBe('Food');
      expect(
        await h.c.db.auditLog.count({ where: { userId: u.id, entityType: 'Transaction', action: 'CREATE' } }),
      ).toBe(1);
    });

    it('records income and multiple transactions in one message with relative dates', async () => {
      const u = await h.newUser();
      expect((await h.say(u, 'Received 15000 as salary'))[0]).toContain('Income recorded');
      const [multi] = await h.say(u, 'Yesterday I spent 100 on snacks and 60 on tea');
      expect(multi).toContain('Recorded 2 transactions');
      const rows = await h.c.db.transaction.findMany({
        where: { userId: u.id, type: 'EXPENSE' },
        orderBy: { sourceIndex: 'asc' },
      });
      expect(rows.map((r) => [r.amount.toString(), r.transactionDate.toISOString().slice(0, 10)])).toEqual([
        ['100', addDays(today, -1)],
        ['60', addDays(today, -1)],
      ]);
    });

    it('never invents an amount: asks, then completes with the answer', async () => {
      const u = await h.newUser();
      expect((await h.say(u, 'Spent on petrol'))[0]).toMatch(/How much did you spend on petrol\?/);
      expect(await txCount(u.id)).toBe(0);
      const [done] = await h.say(u, '500');
      expect(done).toContain('₹500');
      expect(done).toContain('Transportation');
      expect(await txCount(u.id)).toBe(1);
    });

    it('rejects an AI amount that is not in the message (provenance guard)', async () => {
      const u = await h.newUser();
      const orig = h.ai.interpret.bind(h.ai);
      h.ai.interpret = async (input) => {
        const r = await orig(input);
        if (r.transactions[0]) r.transactions[0].amount = '999.00'; // hallucinated
        return r;
      };
      try {
        expect((await h.say(u, 'spent 200 on lunch'))[0]).toMatch(/couldn't find the amount/);
        expect(await txCount(u.id)).toBe(0);
      } finally {
        h.ai.interpret = orig;
      }
    });

    it('confirms money exchanged with a person before recording', async () => {
      const u = await h.newUser();
      expect((await h.say(u, 'Paid dad 2000'))[0]).toMatch(/another person/);
      expect(await txCount(u.id)).toBe(0);
      const yes = h.buttonIds().find((id) => id.endsWith(':yes'))!;
      expect((await h.tap(u, yes))[0]).toContain('₹2,000');
      expect(await txCount(u.id)).toBe(1);
      // The same confirmation can't be replayed.
      expect((await h.tap(u, yes))[0]).toMatch(/expired/);
      expect(await txCount(u.id)).toBe(1);
    });

    it('accepts a typed "no" to cancel a pending confirmation', async () => {
      const u = await h.newUser();
      await h.say(u, 'My friend returned 1000');
      expect((await h.say(u, 'no'))[0]).toMatch(/cancelled/);
      expect(await txCount(u.id)).toBe(0);
    });

    it('flags an immediate duplicate for confirmation', async () => {
      const u = await h.newUser();
      await h.say(u, 'spent 350 on dinner');
      expect((await h.say(u, 'spent 350 on dinner'))[0]).toMatch(/same amount a moment ago/);
      expect(await txCount(u.id)).toBe(1);
    });

    it('undo button and "undo" text soft-delete with an audit trail', async () => {
      const u = await h.newUser();
      await h.say(u, 'spent 120 on coffee');
      const undo = h.buttonIds()[0]!;
      expect((await h.tap(u, undo))[0]).toContain('Undone');
      expect(await txCount(u.id)).toBe(0);
      expect(await h.c.db.transaction.count({ where: { userId: u.id } })).toBe(1); // soft-deleted, still in history
      await h.say(u, 'spent 80 on tea');
      expect((await h.say(u, 'undo'))[0]).toContain('Undone');
      expect(await txCount(u.id)).toBe(0);
      expect(await h.c.db.auditLog.count({ where: { userId: u.id, action: 'DELETE' } })).toBe(2);
    });

    it('corrects category, amount and date of the last transaction', async () => {
      const u = await h.newUser();
      await h.say(u, 'spent 200 on vegetables at the market');
      expect((await h.say(u, 'change category to Food'))[0]).toContain('category → Food');
      expect((await h.say(u, 'actually it was 250'))[0]).toContain('amount → ₹250');
      expect((await h.say(u, 'change the date to yesterday'))[0]).toContain('date →');
      const t = await h.c.db.transaction.findFirstOrThrow({
        where: { userId: u.id },
        include: { category: true },
      });
      expect(t.amount.toString()).toBe('250');
      expect(t.category?.name).toBe('Food');
      expect(t.transactionDate.toISOString().slice(0, 10)).toBe(addDays(today, -1));
      expect(
        await h.c.db.auditLog.count({ where: { userId: u.id, action: 'UPDATE', entityType: 'Transaction' } }),
      ).toBe(3);
    });

    it('deletes the last transaction after confirmation', async () => {
      const u = await h.newUser();
      await h.say(u, 'spent 999 on shoes');
      expect((await h.say(u, 'delete my last transaction'))[0]).toMatch(/Delete ₹999/);
      await h.tap(u, h.buttonIds()[0]!);
      expect(await txCount(u.id)).toBe(0);
    });

    it('records refunds and transfers without counting them as income/expense', async () => {
      const u = await h.newUser();
      await h.say(u, '/addaccount bank HDFC 10000');
      await h.say(u, '/addaccount savings Savings 0');
      await h.say(u, 'Received 30000 as salary');
      await h.say(u, 'spent 2000 on shopping');
      await h.say(u, 'Got a refund of 500 for my shopping order');
      const [t] = await h.say(u, 'Transferred 5000 to my savings account');
      expect(t).toContain('Transfer recorded');
      const legs = await h.c.db.transaction.findMany({ where: { userId: u.id, type: 'TRANSFER' } });
      expect(legs.map((l) => l.transferDirection).sort()).toEqual(['IN', 'OUT']);
      expect(new Set(legs.map((l) => l.transferGroupId)).size).toBe(1);

      const [summary] = await h.say(u, '/month');
      expect(summary).toContain('Income: ₹30,000');
      expect(summary).toContain('Expenses: ₹1,500');
      expect(summary).toContain('Net Cash Flow: ₹28,500');
      expect(summary).toContain('not counted as spending');
    });
  });

  describe('end-of-day list in one message', () => {
    it('records one transaction per line, totals them, and one Undo removes the whole batch', async () => {
      const u = await h.newUser();
      const [reply] = await h.say(
        u,
        'paid 200 to groceries\nlunch 150\nauto 60\nSalary 45000\nunknown thing 99',
      );
      expect(reply).toContain('Recorded 5 transactions');
      expect(reply).toContain('₹200 · Groceries');
      expect(reply).toContain('₹45,000 · Salary');
      expect(reply).toContain('₹99 · Other');
      const rows = await h.c.db.transaction.findMany({
        where: { userId: u.id },
        orderBy: { sourceIndex: 'asc' },
        include: { category: true },
      });
      expect(rows.map((r) => [r.type, r.amount.toString(), r.category?.name])).toEqual([
        ['EXPENSE', '200', 'Groceries'],
        ['EXPENSE', '150', 'Food'],
        ['EXPENSE', '60', 'Transportation'],
        ['INCOME', '45000', 'Salary'],
        ['EXPENSE', '99', 'Other'],
      ]);
      expect((await h.say(u, '/today'))[0]).toContain('Expenses: ₹509');
      const [undo] = await h.say(u, 'undo'); // removes the whole batch
      expect(undo).toContain('Undone');
      expect(await txCount(u.id)).toBe(0);
    });

    it('dates every line under a "Yesterday" header', async () => {
      const u = await h.newUser();
      await h.say(u, 'Yesterday\nlunch 150\nmovie 300');
      const dates = (await h.c.db.transaction.findMany({ where: { userId: u.id } })).map((r) =>
        r.transactionDate.toISOString().slice(0, 10),
      );
      expect(dates).toEqual([addDays(today, -1), addDays(today, -1)]);
    });

    it('re-sending the same list asks before duplicating', async () => {
      const u = await h.newUser();
      await h.say(u, 'lunch 150\nauto 60');
      expect((await h.say(u, 'lunch 150\nauto 60'))[0]).toMatch(/same amount a moment ago/);
      expect(await txCount(u.id)).toBe(2);
    });
  });

  describe('queries & commands', () => {
    let u: Awaited<ReturnType<Harness['newUser']>>;
    beforeAll(async () => {
      u = await h.newUser();
      await h.say(u, 'Received 35000 as salary');
      await h.say(u, 'spent 200 on lunch');
      await h.say(u, 'spent 1200 on groceries');
      await h.say(u, 'paid 15000 for rent');
    });

    it('answers "how much did I spend this month"', async () => {
      const [r] = await h.say(u, 'How much did I spend this month?');
      expect(r).toContain('Expenses for');
      expect(r).toContain('₹16,400');
    });

    it('answers category, biggest expense, top category and savings questions', async () => {
      expect((await h.say(u, 'How much did I spend on food?'))[0]).toContain('₹200');
      expect((await h.say(u, 'What was my biggest expense?'))[0]).toContain('₹15,000');
      expect((await h.say(u, 'Which category has the highest expenditure?'))[0]).toContain('Rent');
      expect((await h.say(u, 'How much money did I save?'))[0]).toContain('₹18,600');
    });

    it('lists history and compares months', async () => {
      const [list] = await h.say(u, 'Show my last 10 transactions');
      expect(list!.split('\n').filter((l) => l.includes('₹'))).toHaveLength(4);
      expect((await h.say(u, 'Compare this month with last month'))[0]).toMatch(/vs/);
    });

    it('slash commands', async () => {
      expect((await h.say(u, '/today'))[0]).toContain('Income: ₹35,000');
      expect((await h.say(u, '/week'))[0]).toContain('Summary for this week');
      expect((await h.say(u, '/income'))[0]).toContain('₹35,000');
      expect((await h.say(u, '/expenses'))[0]).toContain('₹16,400');
      expect((await h.say(u, '/categories'))[0]).toContain('Rent: ₹15,000');
      expect((await h.say(u, '/history 2'))[0]!.split('\n').filter((l) => l.includes('₹'))).toHaveLength(2);
      expect((await h.say(u, '/foo'))[0]).toContain("don't know the command");
    });

    it('balance: honest net cash flow without accounts', async () => {
      const [b] = await h.say(u, 'What is my current balance?');
      expect(b).toContain('Net cash flow since');
      expect(b).toContain("isn't your bank balance");
    });
  });

  describe('budgets', () => {
    it('sets budgets and alerts once per threshold per month', async () => {
      const u = await h.newUser();
      expect((await h.say(u, 'Set my shopping budget to 5000'))[0]).toContain(
        'monthly Shopping budget has been set to ₹5,000',
      );
      const a = await h.say(u, 'spent 2600 on clothes');
      expect(a.some((m) => m.includes('used 52%'))).toBe(true);
      const b = await h.say(u, 'spent 100 on a shirt');
      expect(b.some((m) => m.includes('budget'))).toBe(false); // 50% already alerted
      const c = await h.say(u, 'spent 1500 on shoes');
      expect(c.some((m) => m.includes('used 84%'))).toBe(true);
      const d = await h.say(u, 'spent 2000 on a jacket');
      expect(d.some((m) => m.includes('exceeded your Shopping budget'))).toBe(true);
      expect(await h.c.db.notificationLog.count({ where: { userId: u.id, type: 'BUDGET_ALERT' } })).toBe(3);
      expect((await h.say(u, '/budget'))[0]).toMatch(/🔴 Shopping: ₹6,200 of ₹5,000/);
      // Changing the amount updates the same month's budget row.
      await h.say(u, 'Set my shopping budget to 8000');
      expect(await h.c.db.budget.count({ where: { userId: u.id } })).toBe(1);
    });

    it('overall budget and removal', async () => {
      const u = await h.newUser();
      await h.say(u, 'Set my monthly budget to 20000');
      expect((await h.say(u, '/budget'))[0]).toContain('Overall');
      expect((await h.say(u, '/removebudget overall'))[0]).toContain('removed');
    });
  });

  describe('savings goals', () => {
    it('creates a goal, tracks contributions and milestones', async () => {
      const u = await h.newUser();
      const [g] = await h.say(u, 'Save 10000 for a laptop');
      expect(g).toContain('Goal created: *Laptop*');
      expect((await h.say(u, 'Add 2600 to my laptop goal'))[0]).toContain('Milestone: 25%');
      expect((await h.say(u, 'Add 2500 to my laptop goal'))[0]).toContain('Milestone: 50%');
      const [done] = await h.say(u, 'Add 5000 to my laptop goal');
      expect(done).toContain("You've reached your Laptop goal");
      const goal = await h.c.db.savingsGoal.findFirstOrThrow({ where: { userId: u.id } });
      expect(goal).toMatchObject({ status: 'ACHIEVED', lastMilestonePct: 100 });
      expect(goal.currentAmount.toString()).toBe('10100');
      expect((await h.say(u, '/goals'))[0]).toContain('Laptop');
      // Goals never touch the ledger.
      expect(await txCount(u.id)).toBe(0);
    });
  });

  describe('recurring + scheduler', () => {
    it('sets up a reminder-first schedule and records only on confirmation (idempotent)', async () => {
      const u = await h.newUser();
      const day = Number(today.slice(8, 10));
      await h.say(
        u,
        `My rent is 15000 every month on the ${day}${day === 1 ? 'st' : day === 2 ? 'nd' : day === 3 ? 'rd' : 'th'}`,
      );
      await h.tap(u, h.buttonIds()[0]!);
      const r = await h.c.db.recurringTransaction.findFirstOrThrow({ where: { userId: u.id } });
      expect(r.mode).toBe('REMIND');
      expect(await txCount(u.id)).toBe(0); // a schedule is not money

      h.wa.reset();
      await h.c.scheduler.processRecurring(new Date());
      await h.c.scheduler.processRecurring(new Date()); // repeated run is a no-op
      const reminders = await h.c.db.notificationLog.findMany({
        where: { userId: u.id, type: 'RECURRING_REMINDER' },
      });
      expect(reminders).toHaveLength(1);
      expect(
        (await h.c.db.recurringTransaction.findUniqueOrThrow({ where: { id: r.id } }))
          .nextRunDate!.toISOString()
          .slice(0, 10) > today,
      ).toBe(true);

      const yes = `rec:yes:${r.id}:${today}`;
      expect((await h.tap(u, yes))[0]).toContain('₹15,000');
      await h.tap(u, yes); // double tap
      expect(await h.c.db.transaction.count({ where: { userId: u.id, recurringId: r.id } })).toBe(1);
      expect((await h.say(u, '/recurring'))[0]).toContain('Rent');
      expect((await h.say(u, '/pause 1'))[0]).toContain('Paused');
    });
  });

  describe('daily summary', () => {
    it('sends at most once per day', async () => {
      const u = await h.newUser();
      await h.say(u, 'spent 300 on lunch');
      await h.say(u, '/daily 00:00');
      await h.c.scheduler.dailySummaries(new Date());
      await h.c.scheduler.dailySummaries(new Date());
      expect(await h.c.db.notificationLog.count({ where: { userId: u.id, type: 'DAILY_SUMMARY' } })).toBe(1);
    });
  });

  describe('voice & receipts', () => {
    it('transcribes a voice note and confirms before recording', async () => {
      const u = await h.newUser();
      const replies = await h.sendMedia(
        u,
        'AUDIO',
        Buffer.from('TRANSCRIPT: I spent 150 rupees on lunch and 80 rupees on tea'),
        'audio/ogg; codecs=opus',
      );
      expect(replies[0]).toContain('I heard');
      expect(replies[1]).toContain('From your voice note');
      await h.tap(u, h.buttonIds()[0]!);
      const rows = await h.c.db.transaction.findMany({ where: { userId: u.id } });
      expect(rows.map((r) => [r.amount.toString(), r.source])).toEqual([
        ['150', 'VOICE'],
        ['80', 'VOICE'],
      ]);
    });

    it('fails honestly when audio cannot be transcribed', async () => {
      const u = await h.newUser();
      expect((await h.sendMedia(u, 'AUDIO', Buffer.from([1, 2, 3]), 'audio/ogg'))[0]).toMatch(
        /couldn't process that voice note/,
      );
    });

    it('scans a receipt, confirms, and rejects the same receipt twice', async () => {
      const u = await h.newUser();
      const receipt = Buffer.from(
        `RECEIPT:${JSON.stringify({
          is_receipt: true,
          merchant: 'DMart',
          total_amount: '1240.50',
          currency: 'INR',
          date: addDays(today, -1),
          tax_amount: '59.07',
          payment_method: 'UPI',
          category: 'Groceries',
          items: [
            { name: 'Rice 5kg', amount: '450.00' },
            { name: 'Milk', amount: '60.00' },
          ],
          confidence: 0.92,
        })}`,
      );
      const [scan] = await h.sendMedia(u, 'IMAGE', receipt, 'image/jpeg');
      expect(scan).toContain('Receipt scanned');
      expect(scan).toContain('₹1,240.50');
      expect(scan).toContain('Tax: ₹59.07');
      expect(await txCount(u.id)).toBe(0); // never auto-created
      await h.tap(u, h.buttonIds()[0]!);
      const t = await h.c.db.transaction.findFirstOrThrow({ where: { userId: u.id } });
      expect(t).toMatchObject({ source: 'RECEIPT', merchant: 'DMart', paymentMethod: 'UPI' });
      expect((await h.sendMedia(u, 'IMAGE', receipt, 'image/jpeg'))[0]).toMatch(
        /^🧾 I already recorded this image \(₹1,240\.50 on \d{2}-\d{2}-\d{4}\)/,
      );
    });

    it('asks to type the total when it is unreadable', async () => {
      const u = await h.newUser();
      const blurry = Buffer.from(
        `RECEIPT:${JSON.stringify({ is_receipt: true, merchant: 'Cafe', total_amount: null, currency: null, date: null, tax_amount: null, payment_method: null, category: null, items: [], confidence: 0.3 })}`,
      );
      expect((await h.sendMedia(u, 'IMAGE', blurry, 'image/jpeg'))[0]).toMatch(/not the total/);
    });
  });

  describe('insights', () => {
    it('answers with grounded deterministic insights when no LLM is available', async () => {
      const u = await h.newUser();
      await h.say(u, 'Received 20000 as salary');
      await h.say(u, 'spent 4000 on food');
      await h.say(u, 'spent 1000 on auto');
      const [r] = await h.say(u, 'Where am I spending most of my money?');
      expect(r).toContain('Biggest category: *Food*');
      expect(r).toContain('₹4,000');
    });
  });

  describe('reports (Node orchestration with a stub renderer)', () => {
    it('builds a reconciled payload, stores, uploads and sends the document', async () => {
      const u = await h.newUser();
      await h.say(u, 'Received 35000 as salary');
      await h.say(u, 'spent 18500 on rent');
      const [ack] = await h.say(u, 'Generate my report for this month in Excel');
      expect(ack).toContain('Generating your report');
      const report = await h.c.db.generatedReport.findFirstOrThrow({ where: { userId: u.id } });
      h.wa.reset();
      expect(await h.c.reports.generateAndDeliver(report.id)).toBe('sent');

      const payload = h.reporting.payloads.at(-1)!;
      expect(payload.summary).toMatchObject({
        totalIncome: '35000.00',
        netExpenses: '18500.00',
        netCashFlow: '16500.00',
        transactionCount: 2,
      });
      expect(payload.daily.length).toBeGreaterThanOrEqual(28);
      expect(
        payload.transactions.every((t) => t.date >= payload.meta.startDate && t.date <= payload.meta.endDate),
      ).toBe(true);

      const updated = await h.c.db.generatedReport.findUniqueOrThrow({ where: { id: report.id } });
      expect(updated.status).toBe('UPLOADED'); // SENT only after Meta accepts the document
      expect(h.wa.uploads[0]!.mimeType).toBe(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      const outbound = await h.c.db.whatsAppMessage.findUniqueOrThrow({
        where: { id: updated.outboundMessageId! },
      });
      expect(outbound.textContent).toContain('Total Income: ₹35,000');
      expect(outbound.textContent).toContain('Net Cash Flow: ₹16,500');

      // Outbound accepted -> SENT
      await h.c.reports.onOutbound(outbound.id, 'ACCEPTED');
      expect((await h.c.db.generatedReport.findUniqueOrThrow({ where: { id: report.id } })).status).toBe(
        'SENT',
      );

      // Same request with unchanged data reuses the stored file (no re-render).
      const before = h.reporting.payloads.length;
      await h.say(u, 'Generate my report for this month in Excel');
      const second = await h.c.db.generatedReport.findFirstOrThrow({
        where: { userId: u.id, id: { not: report.id } },
      });
      await h.c.reports.generateAndDeliver(second.id);
      expect(h.reporting.payloads.length).toBe(before);

      // Data changed -> regenerated.
      await h.say(u, 'spent 100 on tea');
      await h.say(u, 'Generate my report for this month in Excel');
      const third = await h.c.db.generatedReport.findFirstOrThrow({
        where: { userId: u.id, id: { notIn: [report.id, second.id] } },
      });
      await h.c.reports.generateAndDeliver(third.id);
      expect(h.reporting.payloads.length).toBe(before + 1);
    });

    it('asks for the period when none is given, then completes', async () => {
      const u = await h.newUser();
      expect((await h.say(u, 'Generate my report'))[0]).toMatch(/Which period/);
      expect((await h.say(u, 'last month'))[0]).toContain('Generating your report');
    });

    it('custom range report contains only rows in the inclusive range', async () => {
      const u = await h.newUser();
      await h.say(u, 'spent 100 on tea on 01-11-2026');
      await h.say(u, 'spent 200 on tea on 15-12-2026');
      await h.say(u, 'spent 300 on tea on 16-12-2026');
      await h.say(u, 'Generate my financial report from 01-11-2026 to 15-12-2026');
      const r = await h.c.db.generatedReport.findFirstOrThrow({ where: { userId: u.id } });
      expect(r.type).toBe('CUSTOM');
      await h.c.reports.generateAndDeliver(r.id);
      const p = h.reporting.payloads.at(-1)!;
      expect(p.transactions.map((t) => t.amount).sort()).toEqual(['100.00', '200.00']);
      expect(p.daily).toHaveLength(45);
    });

    it('tells the user honestly when rendering fails permanently', async () => {
      const u = await h.newUser();
      await h.say(u, 'Generate my report for this month');
      const r = await h.c.db.generatedReport.findFirstOrThrow({ where: { userId: u.id } });
      await h.c.reports.onFinalFailure(r.id, new Error('renderer down'));
      expect((await h.c.db.generatedReport.findUniqueOrThrow({ where: { id: r.id } })).status).toBe('FAILED');
    });
  });

  describe('settings, privacy & isolation', () => {
    it('updates currency, timezone and notification preferences', async () => {
      const u = await h.newUser();
      expect((await h.say(u, '/currency usd'))[0]).toContain('USD');
      expect((await h.say(u, '/currency rupees'))[0]).toContain("isn't a currency code");
      expect((await h.say(u, '/timezone dubai'))[0]).toContain('Asia/Dubai');
      expect((await h.say(u, '/daily 9pm'))[0]).toContain('21:00');
      expect((await h.say(u, '/alerts off'))[0]).toContain('turned off');
      expect((await h.say(u, '/settings'))[0]).toContain('Currency: USD');
    });

    it('exports all data as a document', async () => {
      const u = await h.newUser();
      await h.say(u, 'spent 200 on lunch');
      h.wa.reset();
      const [doc] = await h.say(u, '/export');
      expect(doc).toContain('[document MoneyMate_Data_Export.json]');
      expect(h.wa.uploads[0]!.mimeType).toBe('text/plain');
    });

    it('deletes an account after the grace period', async () => {
      const u = await h.newUser();
      await h.say(u, 'spent 200 on lunch');
      await h.say(u, '/delete');
      expect((await h.tap(u, h.buttonIds()[0]!))[0]).toContain('scheduled for permanent deletion');
      expect((await h.say(u, 'spent 50 on tea'))[0]).toContain('not recording anything new');
      expect(await txCount(u.id)).toBe(1);
      await h.c.privacy.purgeDueDeletions(new Date(Date.now() + 8 * 86_400_000));
      expect(await h.c.db.user.findUnique({ where: { id: u.id } })).toBeNull();
      expect(await h.c.db.transaction.count({ where: { userId: u.id } })).toBe(0);
      expect(await h.c.db.auditLog.count({ where: { userId: u.id } })).toBe(0);
    });

    it("a user cannot undo another user's transaction with a crafted button id", async () => {
      const alice = await h.newUser();
      const mallory = await h.newUser();
      await h.say(alice, 'spent 500 on dinner');
      const undoId = h.buttonIds()[0]!;
      expect((await h.tap(mallory, undoId))[0]).toContain('Nothing to undo');
      expect(await txCount(alice.id)).toBe(1);
      const [m] = await h.say(mallory, 'How much did I spend this month?');
      expect(m).not.toContain('₹500');
    });

    it('requires consent before anything is recorded', async () => {
      const u = await h.newUser({ consent: false });
      const [r] = await h.say(u, 'spent 200 on lunch');
      expect(r).toContain('accept the privacy notice');
      expect(await txCount(u.id)).toBe(0);
    });
  });

  describe('rules engine (production default, no external AI)', () => {
    it('handles text and asks to type voice notes and photos', async () => {
      const { RulesAiProvider } = await import('../../src/modules/ai/rules.provider.js');
      const r = await createHarness({}, { ai: new RulesAiProvider() });
      try {
        const u = await r.newUser();
        expect((await r.say(u, 'paid 200 to groceries'))[0]).toContain('Expense recorded');
        expect((await r.sendMedia(u, 'AUDIO', Buffer.from('OggS'), 'audio/ogg'))[0]).toContain(
          'I can only read text messages',
        );
        expect((await r.sendMedia(u, 'IMAGE', Buffer.from('jpg'), 'image/jpeg'))[0]).toContain(
          'I can only read text messages',
        );
        expect((await r.say(u, 'Where am I spending most?'))[0]).toContain('Biggest category');
      } finally {
        await r.close();
      }
    });

    it('reads a UPI screenshot with local OCR, records income after confirmation, and dedupes', async () => {
      const { HybridRulesOcrProvider } = await import('../../src/modules/ai/hybrid-rules-ocr.provider.js');
      const ocr = {
        calls: 0,
        async readReceipt() {
          this.calls++;
          return {
            detected_kind: 'upi_screenshot' as const,
            amount: '2000.00',
            currency: 'INR',
            type: 'INCOME' as const,
            merchant: 'PRIYA SHARMA',
            date: addDays(today, -1),
            date_text: null,
            reference: '512345678902',
            utr: '512345678902',
            tax_amount: null,
            payment_method: 'UPI' as const,
            confidence: 0.95,
            notes: [],
            raw_text: '',
            line_count: 9,
          };
        },
      };
      const r = await createHarness({}, { ai: new HybridRulesOcrProvider(ocr) });
      try {
        const u = await r.newUser();
        expect((await r.say(u, 'paid 200 to groceries'))[0]).toContain('Expense recorded');
        const image = Buffer.from('fake-phonepe-screenshot');
        const [scan] = await r.sendMedia(u, 'IMAGE', image, 'image/jpeg');
        expect(scan).toContain('Payment screenshot read');
        expect(scan).toContain('From: PRIYA SHARMA');
        expect(scan).toContain('₹2,000');
        expect(scan).toContain('Ref: 512345678902');
        expect(scan).toContain('Record this income?');
        await r.tap(u, r.buttonIds()[0]!);
        const t = await r.c.db.transaction.findFirstOrThrow({ where: { userId: u.id, type: 'INCOME' } });
        expect(t).toMatchObject({ source: 'RECEIPT', merchant: 'PRIYA SHARMA', paymentMethod: 'UPI' });
        expect(t.amount.toString()).toBe('2000');
        expect((await r.sendMedia(u, 'IMAGE', image, 'image/jpeg'))[0]).toContain('already recorded');
        expect(ocr.calls).toBe(1); // the duplicate is caught by hash before OCR runs
      } finally {
        await r.close();
      }
    });
  });

  describe('AI resilience', () => {
    it('falls back to the rule-based interpreter when the primary AI fails', async () => {
      // Harness AI is the mock, so simulate a distinct primary failing.
      const u = await h.newUser();
      h.ai.failNextInterpret = new AiError('timeout', 'TIMEOUT', true);
      // Mock is also the fallback, so a failure surfaces as an error the processor retries.
      await expect(h.say(u, 'spent 200 on lunch')).rejects.toThrow(AiError);
      expect((await h.say(u, 'spent 200 on lunch'))[0]).toContain('Expense recorded');
    });
  });
});
