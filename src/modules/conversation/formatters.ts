import { formatDate, fromDbDate, type Ymd } from '../../shared/utils/dates.js';
import { formatMoney, formatPercent, money } from '../../shared/utils/money.js';
import type { BudgetStatus } from '../budgets/budget.service.js';
import type { PeriodComparison, Summary } from '../finance/calculator.js';
import type { BalanceReport } from '../finance/finance.service.js';
import type { GoalProgress } from '../goals/goal.service.js';
import type { RecurringRecord } from '../recurring/recurring.service.js';
import { describeSchedule } from '../recurring/schedule.js';
import type { TransactionDraft, TransactionView } from '../transactions/transaction.service.js';
import type { ConfirmReason } from '../transactions/transaction-guards.js';

const TYPE_LABEL: Record<string, string> = {
  INCOME: 'Income',
  EXPENSE: 'Expense',
  REFUND: 'Refund',
  TRANSFER: 'Transfer',
};
const TYPE_ICON: Record<string, string> = { INCOME: '💰', EXPENSE: '💸', REFUND: '↩️', TRANSFER: '🔁' };

function dateSuffix(date: Ymd, today: Ymd): string {
  return date === today ? '' : `\nDate: ${formatDate(date)}`;
}

export function recorded(views: TransactionView[], today: Ymd, notes: string[] = []): string {
  const visible = views.filter((v) => v.transferDirection !== 'IN');
  const lines: string[] = [];
  if (visible.length === 1) {
    const v = visible[0]!;
    lines.push(`${TYPE_ICON[v.type]} ${TYPE_LABEL[v.type]} recorded successfully!`, '');
    lines.push(`Amount: ${formatMoney(v.amount, v.currency)}`);
    if (v.type === 'TRANSFER') {
      const inLeg = views.find(
        (x) => x.transferGroupId === v.transferGroupId && x.transferDirection === 'IN',
      );
      lines.push(
        `From: ${v.accountName ?? 'Untracked account'}`,
        `To: ${inLeg?.accountName ?? 'Untracked account'}`,
      );
    } else if (v.category) lines.push(`Category: ${v.category}`);
    if (v.description && v.description !== v.category) lines.push(`Description: ${v.description}`);
    if (v.merchant) lines.push(`Merchant: ${v.merchant}`);
    lines.push(dateSuffix(v.date, today).trim());
  } else {
    lines.push(`✅ Recorded ${visible.length} transactions:`, '');
    visible.forEach((v, i) => {
      lines.push(
        `${i + 1}. ${TYPE_ICON[v.type]} ${formatMoney(v.amount, v.currency)} · ${v.category ?? TYPE_LABEL[v.type]}${v.description && v.description !== v.category ? ` · ${v.description}` : ''}${v.date !== today ? ` · ${formatDate(v.date)}` : ''}`,
      );
    });
  }
  if (notes.includes('category_other'))
    lines.push('', 'I filed this under *Other*. Reply "change category to …" to fix it.');
  if (notes.includes('transfer_untracked'))
    lines.push('', 'Tip: add your accounts with /addaccount so transfers update balances.');
  if (notes.includes('foreign_currency'))
    lines.push('', 'Note: non-default currency amounts are kept separately and not converted.');
  return lines
    .filter((l, i, arr) => !(l === '' && arr[i - 1] === ''))
    .join('\n')
    .trim();
}

const REASON_TEXT: Record<ConfirmReason, string> = {
  person: 'This involves another person: is it really an expense/income (not a loan you expect back)?',
  low_confidence: "I'm not fully sure I understood.",
  large_amount: 'This is a large amount.',
  future_date: 'The date is in the future.',
  old_date: 'The date is more than a year ago.',
  possible_duplicate: 'You recorded the same amount a moment ago. Is this a separate transaction?',
  voice: 'From your voice note:',
  model_requested: 'Please double-check:',
  category_guessed: 'I guessed the category.',
  transfer_untracked: "The destination account isn't set up, so only the outgoing side will be recorded.",
};

export function confirmTransactions(
  drafts: TransactionDraft[],
  reasons: ConfirmReason[],
  today: Ymd,
): string {
  const head = reasons
    .filter((r) => r !== 'model_requested' || reasons.length === 1)
    .map((r) => REASON_TEXT[r])
    .join(' ');
  const lines = [head || 'Please confirm:', ''];
  drafts.forEach((d, i) => {
    lines.push(
      `${drafts.length > 1 ? `${i + 1}. ` : ''}${TYPE_ICON[d.type]} ${TYPE_LABEL[d.type]} ${formatMoney(d.amount, d.currency)}${d.categoryName ? ` · ${d.categoryName}` : ''}${d.description && d.description !== d.categoryName ? ` · ${d.description}` : ''}${d.date !== today ? ` · ${formatDate(d.date)}` : ''}`,
    );
  });
  lines.push('', 'Shall I record this?');
  return lines.join('\n');
}

/** "This week (…)" -> "this week (…)" so a period label reads naturally mid-sentence. */
export function inSentence(label: string): string {
  return label.replace(/^(This|Last|Today|Yesterday)\b/, (w) => w.toLowerCase());
}

export function summary(
  s: Summary,
  periodLabel: string,
  opts: { type?: 'INCOME' | 'EXPENSE' | 'ALL' | null; category?: string | null } = {},
): string {
  const c = s.currency;
  const label = inSentence(periodLabel);
  if (s.transactionCount === 0)
    return `No transactions recorded for ${label.toLowerCase().startsWith('today') ? 'today' : label}.`;
  if (opts.category) {
    const line = s.categories.find((x) => x.category === opts.category);
    const incomeLine = s.income_categories.find((x) => x.category === opts.category);
    if (incomeLine)
      return `💰 ${opts.category} income for ${label}: *${formatMoney(incomeLine.total, c)}* (${incomeLine.count} transaction${incomeLine.count === 1 ? '' : 's'}).`;
    return line
      ? `💸 ${opts.category} spending for ${label}: *${formatMoney(line.net, c)}* across ${line.count} transaction${line.count === 1 ? '' : 's'} (${formatPercent(line.share)} of your spending).`
      : `No ${opts.category} spending recorded for ${label}.`;
  }
  if (opts.type === 'EXPENSE') {
    const lines = [`💸 Expenses for ${label}: *${formatMoney(s.netExpenses, c)}*`];
    if (!s.refunds.isZero())
      lines.push(`(${formatMoney(s.expenses, c)} spent − ${formatMoney(s.refunds, c)} refunds)`);
    lines.push(...topCategoryLines(s, 5));
    return lines.join('\n');
  }
  if (opts.type === 'INCOME') {
    const lines = [`💰 Income for ${label}: *${formatMoney(s.income, c)}*`];
    for (const i of s.income_categories.slice(0, 5))
      lines.push(`• ${i.category}: ${formatMoney(i.total, c)}`);
    return lines.join('\n');
  }
  const lines = [
    `📅 *Summary for ${label}*`,
    '',
    `Income: ${formatMoney(s.income, c)}`,
    `Expenses: ${formatMoney(s.netExpenses, c)}`,
    ...(s.refunds.isZero() ? [] : [`(includes ${formatMoney(s.refunds, c)} refunds)`]),
    `Net Cash Flow: ${formatMoney(s.netCashFlow, c)}`,
    `Transactions: ${s.transactionCount}`,
  ];
  if (s.topCategories.length) lines.push('', `Top spending category: ${s.topCategories.join(', ')}.`);
  if (s.highestExpense)
    lines.push(
      `Highest expense: ${formatMoney(s.highestExpense.amount, c)} (${s.highestExpense.description ?? s.highestExpense.category ?? 'expense'}).`,
    );
  if (!s.transfersOut.isZero())
    lines.push(`Transfers between accounts (${formatMoney(s.transfersOut, c)}) are not counted as spending.`);
  if (s.foreignCurrencyRows.length)
    lines.push(`${s.foreignCurrencyRows.length} transaction(s) in other currencies are not included.`);
  return lines.join('\n');
}

function topCategoryLines(s: Summary, n: number): string[] {
  return s.categories
    .slice(0, n)
    .map((x) => `• ${x.category}: ${formatMoney(x.net, s.currency)} (${formatPercent(x.share)})`);
}

export function categories(s: Summary, label: string): string {
  if (s.categories.length === 0) return `No expenses recorded for ${label}.`;
  return [
    `🗂️ *Spending by category - ${label}*`,
    '',
    ...topCategoryLines(s, 13),
    '',
    `Total: ${formatMoney(s.netExpenses, s.currency)}`,
  ].join('\n');
}

export function savingsAnswer(s: Summary, label: string): string {
  if (s.income.isZero() && s.netExpenses.isZero()) return `No transactions recorded for ${label}.`;
  return [
    `🏦 For ${label}: income ${formatMoney(s.income, s.currency)}, spending ${formatMoney(s.netExpenses, s.currency)}.`,
    s.netCashFlow.gte(0)
      ? `That leaves *${formatMoney(s.netCashFlow, s.currency)}* (${formatPercent(s.savingsRate)} of income) - this is income minus spending, not money I've seen moved into savings.`
      : `You spent ${formatMoney(s.netCashFlow.abs(), s.currency)} more than you received.`,
  ].join('\n');
}

export function topCategory(s: Summary, label: string): string {
  const top = s.categories[0];
  if (!top) return `No expenses recorded for ${label}.`;
  return `🏆 Your highest spending category for ${label} is *${top.category}*: ${formatMoney(top.net, s.currency)} (${formatPercent(top.share)} of spending).`;
}

export function comparison(c: PeriodComparison, curLabel: string, prevLabel: string): string {
  const cur = c.current.currency;
  const dir = (v: { isNegative(): boolean; isZero(): boolean }) =>
    v.isZero() ? 'no change' : v.isNegative() ? 'down' : 'up';
  const lines = [
    `📊 *${curLabel} vs ${prevLabel}*`,
    '',
    `Expenses: ${formatMoney(c.current.netExpenses, cur)} vs ${formatMoney(c.previous.netExpenses, cur)} (${dir(c.expenseChange)}${c.expenseChangePct ? ` ${formatPercent(c.expenseChangePct.abs())}` : ''})`,
    `Income: ${formatMoney(c.current.income, cur)} vs ${formatMoney(c.previous.income, cur)} (${dir(c.incomeChange)}${c.incomeChangePct ? ` ${formatPercent(c.incomeChangePct.abs())}` : ''})`,
    `Net Cash Flow: ${formatMoney(c.current.netCashFlow, cur)} vs ${formatMoney(c.previous.netCashFlow, cur)}`,
  ];
  const movers = c.categoryChanges.filter((x) => !x.change.isZero()).slice(0, 3);
  if (movers.length) {
    lines.push('', 'Biggest changes:');
    for (const m of movers)
      lines.push(`• ${m.category}: ${m.change.isNegative() ? '−' : '+'}${formatMoney(m.change.abs(), cur)}`);
  }
  return lines.join('\n');
}

export function history(views: TransactionView[], title: string, today: Ymd): string {
  if (views.length === 0) return 'No transactions found.';
  const lines = [`🧾 *${title}*`, ''];
  for (const v of views) {
    const sign = v.type === 'INCOME' || v.type === 'REFUND' ? '+' : v.type === 'TRANSFER' ? '⇄' : '−';
    lines.push(
      `${v.date === today ? 'Today' : formatDate(v.date)} · ${sign}${formatMoney(v.amount, v.currency)} · ${v.category ?? TYPE_LABEL[v.type]}${v.description && v.description !== v.category ? ` · ${v.description}` : ''}`,
    );
  }
  return lines.join('\n');
}

export function balance(b: BalanceReport, currency: string): string {
  if (b.accounts.length > 0) {
    const total = b.accounts
      .filter((a) => a.currency === currency)
      .reduce((t, a) => t.plus(a.balance), money(0));
    const lines = ['🏦 *Your balances*', ''];
    for (const a of b.accounts) lines.push(`• ${a.name}: ${formatMoney(a.balance, a.currency)}`);
    lines.push('', `Total: *${formatMoney(total, currency)}*`);
    if (b.accountsWithoutOpening.length)
      lines.push(`(${b.accountsWithoutOpening.join(', ')}: opening balance not set)`);
    if (b.untrackedCount > 0)
      lines.push(
        `${b.untrackedCount} transaction(s) aren't linked to an account and are not part of these balances.`,
      );
    return lines.join('\n');
  }
  if (!b.firstRecordDate) return 'You haven\'t recorded any transactions yet. Try: "Spent 200 on lunch".';
  return [
    `📈 Net cash flow since ${formatDate(b.firstRecordDate)}: *${formatMoney(b.netCashFlowSinceStart, currency)}*`,
    '',
    "This is income minus spending you've recorded. It isn't your bank balance, because I don't know your opening balances.",
    'To track real balances, add an account with its current balance, e.g. /addaccount bank HDFC 25000',
  ].join('\n');
}

export function budgets(statuses: BudgetStatus[], monthLabel: string, currency: string): string {
  if (statuses.length === 0) return 'You have no budgets yet. Try: "Set my food budget to 5000".';
  const icon = (s: BudgetStatus) =>
    s.status === 'Exceeded' ? '🔴' : s.status === 'Near limit' ? '🟠' : '🟢';
  const lines = [`🎯 *Budgets - ${monthLabel}*`, ''];
  for (const s of statuses) {
    lines.push(
      `${icon(s)} ${s.category}: ${formatMoney(s.spent, currency)} of ${formatMoney(s.amount, currency)} (${formatPercent(s.utilisation)})${s.remaining.isNegative() ? ` · over by ${formatMoney(s.remaining.abs(), currency)}` : ` · ${formatMoney(s.remaining, currency)} left`}`,
    );
  }
  return lines.join('\n');
}

export function goals(list: GoalProgress[], currency: string): string {
  if (list.length === 0) return 'No savings goals yet. Try: "Save 10000 for a laptop by June".';
  const lines = ['🎯 *Your savings goals*', ''];
  list.forEach((g, i) => {
    const bar = progressBar(Number(g.progress.toDecimalPlaces(2).toString()));
    lines.push(`${i + 1}. *${g.goal.name}*${g.goal.status === 'ACHIEVED' ? ' ✅' : ''}`);
    lines.push(
      `   ${bar} ${formatPercent(g.progress)} · ${formatMoney(g.saved, currency)} of ${formatMoney(g.target, currency)}`,
    );
    if (g.remaining.gt(0))
      lines.push(
        `   ${formatMoney(g.remaining, currency)} to go${g.goal.targetDate ? ` by ${formatDate(fromDbDate(g.goal.targetDate))}` : ''}${g.monthlyNeeded ? ` (~${formatMoney(g.monthlyNeeded.toDecimalPlaces(0), currency)}/month)` : ''}`,
      );
  });
  lines.push('', 'Add money with: "Add 2000 to my laptop goal".');
  return lines.join('\n');
}

export function progressBar(fraction: number, width = 10): string {
  const filled = Math.max(0, Math.min(width, Math.round(fraction * width)));
  return '▓'.repeat(filled) + '░'.repeat(width - filled);
}

export function recurringList(list: RecurringRecord[], currency: string): string {
  if (list.length === 0)
    return 'No recurring payments set up. Try: "My rent is 15000 every month on the 1st".';
  const lines = ['🔁 *Recurring transactions*', '(scheduled, not counted until they happen)', ''];
  list.forEach((r, i) => {
    lines.push(
      `${i + 1}. ${r.description}: ${formatMoney(r.amount.toString(), currency)} ${describeSchedule(r)}${r.nextRunDate ? ` · next ${formatDate(fromDbDate(r.nextRunDate))}` : ''}${r.status === 'PAUSED' ? ' · ⏸ paused' : ''}${r.mode === 'AUTO' ? ' · auto' : ''}`,
    );
  });
  lines.push('', 'Manage with /pause 1, /resume 1, /stop 1.');
  return lines.join('\n');
}
