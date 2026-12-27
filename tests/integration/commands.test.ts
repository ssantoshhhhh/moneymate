import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UserRecord } from '../../src/modules/users/user.service.js';
import { createHarness, type Harness } from '../helpers/conversation-harness.js';
import { hasDbAndRedis } from '../helpers/integration-env.js';

/** Slash commands end to end on PostgreSQL: every handler, its usage hints and its error replies. */
describe.skipIf(!hasDbAndRedis)('slash commands', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });
  const first = async (u: UserRecord, msg: string) => (await h.say(u, msg))[0]!;

  it('removes budgets and explains what is missing', async () => {
    const u = await h.newUser();
    await h.say(u, 'set a budget of 8000 for food');
    expect(await first(u, '/removebudget Nonexistent')).toBe(`I don't have a "Nonexistent" category.`);
    expect(await first(u, '/removebudget Shopping')).toBe(`You don't have a Shopping budget.`);
    expect(await first(u, '/removebudget Food')).toBe('🗑️ Food budget removed.');
    expect(await first(u, '/removebudget')).toBe(`You don't have an overall budget.`);
  });

  it('sets a budget from "budget for <category> <amount>"', async () => {
    const u = await h.newUser();
    expect(await first(u, 'budget for shopping 3000')).toMatch(/Shopping budget has been set to ₹3,000/);
    expect(await first(u, '/removebudget Shopping')).toBe('🗑️ Shopping budget removed.');
  });

  it('writes period labels naturally inside sentences', async () => {
    const u = await h.newUser();
    await h.say(u, 'spent 200 on lunch');
    expect(await first(u, '/week')).toMatch(
      /^📅 \*Summary for this week \(\d{2}-\d{2}-\d{4} to \d{2}-\d{2}-\d{4}\)\*/,
    );
    expect(await first(u, '/today')).toMatch(/^📅 \*Summary for today \(/);
    expect(await first(u, '/month')).toMatch(/^📅 \*Summary for [A-Z][a-z]+ \d{4}\*/);
    expect(await first(u, '/expense this week')).toMatch(/^💸 Expenses for this week \(/);
    expect(await first(u, '/income last week')).toMatch(/^No transactions recorded for last week \(/);
  });

  it('pauses, resumes and stops recurring transactions', async () => {
    const u = await h.newUser();
    await h.say(u, 'netflix 649 every month on the 5th');
    await h.tap(u, h.buttonIds()[0]!);
    expect(await first(u, '/pause')).toBe('Which one? Type /recurring, then e.g. /pause 1');
    expect(await first(u, '/pause xyz')).toBe(`I couldn't find "xyz". Type /recurring to see the list.`);
    expect(await first(u, '/pause 1')).toBe('⏸ Paused: Netflix.');
    expect(await first(u, '/resume 1')).toBe('▶️ Resumed: Netflix.');
    expect(await first(u, '/stop 1')).toBe('🛑 Stopped: Netflix.');
  });

  it('adds accounts with and without an opening balance', async () => {
    const u = await h.newUser();
    expect(await first(u, '/accounts')).toMatch(/^No accounts yet/);
    expect(await first(u, '/addaccount foo')).toMatch(/^Usage: \/addaccount <type> <name>/);
    expect(await first(u, '/addaccount bank HDFC 25,000')).toBe(
      '🏦 Account added: *HDFC* (bank) with balance ₹25,000 as of today.',
    );
    expect(await first(u, '/addaccount cash Wallet')).toBe(
      "🏦 Account added: *Wallet* (cash) (no opening balance, so I can't show its balance).",
    );
    expect(await first(u, '/addaccount savings SBI -1500.50')).toContain('with balance -₹1,500.50');
    expect(await first(u, '/accounts')).toContain('Total: *₹23,499.50*');
  });

  it('adds custom categories and lists them', async () => {
    const u = await h.newUser();
    expect(await first(u, '/addcategory')).toMatch(/^Usage: \/addcategory Pets/);
    expect(await first(u, '/addcategory Pets')).toBe('🏷️ Added expense category *Pets*.');
    expect(await first(u, '/addcategory Freelance income')).toBe('🏷️ Added income category *Freelance*.');
    expect(await first(u, '/addcategory Pets')).toBe('You already have a "Pets" category.');
    expect(await first(u, '/categories')).toContain('Your custom categories: Freelance, Pets');
  });

  it('caps /history between 1 and 30 entries', async () => {
    const u = await h.newUser();
    await h.say(u, 'spent 200 on lunch');
    expect(await first(u, '/history 2')).toMatch(/^🧾 \*Last 2 transactions\*/);
    expect(await first(u, '/history abc')).toMatch(/^🧾 \*Last 10 transactions\*/);
    expect(await first(u, '/history 99')).toMatch(/^🧾 \*Last 30 transactions\*/);
  });

  it('changes settings and validates input', async () => {
    const u = await h.newUser({ name: 'Command User' });
    expect(await first(u, '/currency')).toBe('Your currency is INR. Change it with e.g. /currency USD');
    expect(await first(u, '/currency XYZ')).toMatch(/isn't a currency code I know/);
    expect(await first(u, '/timezone Mars/Phobos')).toMatch(/isn't a timezone I know/);
    expect(await first(u, '/timezone Asia/Dubai')).toBe('🕒 Timezone set to Asia/Dubai.');
    expect(await first(u, '/name')).toBe('Please tell me the name to use, e.g. /name Asha');
    expect(await first(u, '/name Santosh')).toBe("👋 I'll call you Santosh.");
    const settings = await first(u, '/settings');
    expect(settings).toContain('Name: Santosh (/name)');
    expect(settings).toContain('Timezone: Asia/Dubai');
  });

  it('switches notifications on and off', async () => {
    const u = await h.newUser();
    expect(await first(u, '/daily 9pm')).toBe(`📬 I'll send your daily summary at 21:00 (Asia/Kolkata).`);
    expect(await first(u, '/daily 25:99')).toBe('Use a time like /daily 21:00 or /daily 9pm, or /daily off.');
    expect(await first(u, '/daily off')).toBe('Daily summary turned off.');
    expect(await first(u, '/monthly')).toBe('Use /monthly on or /monthly off.');
    expect(await first(u, '/monthly off')).toBe('Monthly summary turned off.');
    expect(await first(u, '/alerts maybe')).toBe('Use /alerts on or /alerts off.');
    expect(await first(u, '/alerts off')).toBe('Budget alerts turned off.');
    expect(await first(u, '/reminders on')).toBe('Recurring reminders turned on.');
    const settings = await first(u, '/settings');
    expect(settings).toContain('Daily summary: off');
    expect(settings).toContain('Monthly summary: off');
    expect(settings).toContain('Budget alerts: off');
    expect(settings).toContain('Recurring reminders: on');
  });

  it('generates, lists and resends reports', async () => {
    const u = await h.newUser();
    await h.say(u, 'spent 200 on lunch');
    expect(await first(u, '/reports')).toBe('No reports generated yet. Try /report');
    expect(await first(u, '/resend 9')).toBe('Which report? Type /reports to see the list.');
    expect(await first(u, '/report')).toMatch(/^⏳ Generating your report for .+ \(Excel\)/);
    expect(await first(u, '/pdf last month')).toMatch(/^⏳ Generating your report for .+ \(PDF\)/);
    const report = await h.c.db.generatedReport.findFirstOrThrow({ where: { userId: u.id, format: 'XLSX' } });
    await h.c.reports.generateAndDeliver(report.id);
    const list = await first(u, '/reports');
    expect(list).toMatch(/^📁 \*Recent reports\*/);
    expect(list).toContain(`1. ${report.fileName} · uploaded ·`);
    expect(await first(u, '/resend 1')).toBe(`⏳ Preparing ${report.fileName} again…`);
  });

  it('handles deletion requests and unknown commands', async () => {
    const u = await h.newUser();
    expect(await first(u, '/canceldelete')).toBe("Your account isn't scheduled for deletion.");
    expect(await first(u, '/delete')).toMatch(/^⚠️ \*Delete your MoneyMate account\?\*/);
    expect((await h.tap(u, h.buttonIds()[1]!))[0]).toBe('Okay, your account stays as it is.');
    expect(await first(u, '/foo')).toBe("I don't know the command /foo. Type /help to see what I can do.");
    expect(await first(u, '/HELP')).toMatch(/^\*MoneyMate\*/);
  });
});
