import {
  addMonths,
  eachDay,
  endOfMonth,
  formatDate,
  maxYmd,
  minYmd,
  monthLabel,
  startOfMonth,
  WEEKDAY_NAMES,
  dayOfWeek,
  type Ymd,
} from '../../shared/utils/dates.js';
import {
  formatMoney,
  formatPercent,
  money,
  toAmountString,
  type MoneyValue,
} from '../../shared/utils/money.js';
import type { BudgetStatus } from '../budgets/budget.service.js';
import { reconcile, summarize, type LedgerRow, type Summary } from '../finance/calculator.js';

export const REPORT_SCHEMA_VERSION = 1;

export type ReportFormat = 'XLSX' | 'PDF';
export type ReportScope = 'FULL' | 'CATEGORY' | 'INCOME_ONLY' | 'EXPENSE_ONLY';
export type ReportKind = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'YEARLY' | 'CUSTOM';

const a = (v: MoneyValue | string) => toAmountString(v);
const pct = (v: MoneyValue | null) => (v === null ? null : v.toDecimalPlaces(6).toString());

/** Node -> Python contract. All money values are decimal strings. */
export interface ReportPayload {
  schemaVersion: 1;
  reportId: string;
  meta: {
    title: string;
    type: ReportKind;
    scope: ReportScope;
    format: ReportFormat;
    startDate: Ymd;
    endDate: Ymd;
    timezone: string;
    currency: string;
    generatedAt: string;
    userDisplayName: string | null;
    scopeCategory: string | null;
  };
  summary: {
    totalIncome: string;
    totalExpenses: string;
    totalRefunds: string;
    netExpenses: string;
    totalTransfersOut: string;
    totalTransfersIn: string;
    netCashFlow: string;
    openingBalance: string | null;
    closingBalance: string | null;
    balanceNote: string;
    savingsAmount: string;
    savingsRate: string | null;
    transactionCount: number;
    days: number;
    averageDailyExpense: string;
    highestExpense: {
      id: string;
      date: Ymd;
      amount: string;
      description: string | null;
      category: string | null;
    } | null;
    highestExpenseCategory: string | null;
  };
  transactions: {
    id: string;
    date: Ymd;
    time: string | null;
    description: string | null;
    merchant: string | null;
    type: string;
    category: string | null;
    amount: string;
    currency: string;
    paymentMethod: string | null;
    source: string;
    account: string | null;
    transferDirection: string | null;
    createdAt: string;
  }[];
  categoryBreakdown: {
    category: string;
    total: string;
    refunds: string;
    net: string;
    share: string | null;
    count: number;
    average: string;
    highest: string;
    lowest: string;
  }[];
  daily: {
    date: Ymd;
    day: string;
    income: string;
    expenses: string;
    refunds: string;
    net: string;
    count: number;
  }[];
  income: {
    category: string;
    total: string;
    count: number;
    average: string;
    highest: string;
    share: string | null;
    sources: string;
  }[];
  budgets: {
    available: boolean;
    rows: {
      month: string;
      category: string;
      allocated: string;
      actual: string;
      remaining: string;
      utilisation: string | null;
      status: string;
    }[];
  };
  recurring: {
    rows: {
      description: string;
      category: string | null;
      type: string;
      amount: string;
      frequency: string;
      nextPaymentDate: Ymd | null;
      status: string;
      mode: string;
    }[];
  };
  observations: string[];
  excludedForeignCurrency: {
    id: string;
    date: Ymd;
    amount: string;
    currency: string;
    description: string | null;
  }[];
}

export class ReportIntegrityError extends Error {
  constructor(public readonly problems: string[]) {
    super(`report failed reconciliation: ${problems.join('; ')}`);
    this.name = 'ReportIntegrityError';
  }
}

export interface BuildInput {
  reportId: string;
  type: ReportKind;
  scope: ReportScope;
  format: ReportFormat;
  start: Ymd;
  end: Ymd;
  today: Ymd;
  timezone: string;
  currency: string;
  userDisplayName: string | null;
  scopeCategory: string | null;
  /** User-scoped rows for the period (already filtered by scope). */
  rows: LedgerRow[];
  /** Ids of every row owned by the requesting user in the range (isolation check). */
  ownedIds: Set<string>;
  previous: Summary | null;
  budgetsByMonth: { month: Ymd; statuses: BudgetStatus[] }[];
  recurring: ReportPayload['recurring']['rows'];
  balances: { opening: MoneyValue | null; closing: MoneyValue | null; note: string };
  generatedAt: Date;
}

export function reportTitle(
  type: ReportKind,
  scope: ReportScope,
  start: Ymd,
  end: Ymd,
  scopeCategory: string | null,
): string {
  const base =
    type === 'MONTHLY'
      ? monthLabel(start)
      : type === 'YEARLY'
        ? `Year ${start.slice(0, 4)}`
        : type === 'DAILY' && start === end
          ? formatDate(start)
          : `${formatDate(start)} to ${formatDate(end)}`;
  const what =
    scope === 'INCOME_ONLY'
      ? 'Income Report'
      : scope === 'EXPENSE_ONLY'
        ? 'Expense Report'
        : scope === 'CATEGORY'
          ? `${scopeCategory ?? 'Category'} Expense Report`
          : 'Financial Report';
  return `${base} ${what}`;
}

export function reportFileName(title: string, format: ReportFormat): string {
  return `${title.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '')}.${format === 'PDF' ? 'pdf' : 'xlsx'}`;
}

/**
 * Builds the payload and proves it reconciles with the ledger rows before a
 * single cell is rendered. Throws ReportIntegrityError on any mismatch.
 */
export function buildReportPayload(input: BuildInput): { payload: ReportPayload; summary: Summary } {
  const summary = summarize(input.rows, {
    currency: input.currency,
    start: input.start,
    end: input.end,
    today: input.today,
  });
  const problems = reconcile(summary, input.rows, { allowedIds: input.ownedIds });
  if (input.rows.some((r) => r.type === 'TRANSFER') && (summary.income.lt(0) || summary.expenses.lt(0)))
    problems.push('transfer leaked into totals');
  if (problems.length) throw new ReportIntegrityError(problems);

  const title = reportTitle(input.type, input.scope, input.start, input.end, input.scopeCategory);
  const sameCurrency = input.rows.filter((r) => r.currency === input.currency);

  const budgetRows = input.budgetsByMonth.flatMap(({ month, statuses }) =>
    statuses.map((s) => ({
      month: monthLabel(month),
      category: s.category,
      allocated: a(s.amount),
      actual: a(s.spent),
      remaining: a(s.remaining),
      utilisation: pct(s.utilisation),
      status: s.status,
    })),
  );

  const payload: ReportPayload = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    reportId: input.reportId,
    meta: {
      title,
      type: input.type,
      scope: input.scope,
      format: input.format,
      startDate: input.start,
      endDate: input.end,
      timezone: input.timezone,
      currency: input.currency,
      generatedAt: input.generatedAt.toISOString(),
      userDisplayName: input.userDisplayName,
      scopeCategory: input.scopeCategory,
    },
    summary: {
      totalIncome: a(summary.income),
      totalExpenses: a(summary.expenses),
      totalRefunds: a(summary.refunds),
      netExpenses: a(summary.netExpenses),
      totalTransfersOut: a(summary.transfersOut),
      totalTransfersIn: a(summary.transfersIn),
      netCashFlow: a(summary.netCashFlow),
      openingBalance: input.balances.opening ? a(input.balances.opening) : null,
      closingBalance: input.balances.closing ? a(input.balances.closing) : null,
      balanceNote: input.balances.note,
      savingsAmount: a(summary.savings),
      savingsRate: pct(summary.savingsRate),
      transactionCount: summary.transactionCount,
      days: summary.days,
      averageDailyExpense: a(summary.averageDailyExpense),
      highestExpense: summary.highestExpense
        ? {
            id: summary.highestExpense.id,
            date: summary.highestExpense.date,
            amount: a(summary.highestExpense.amount),
            description: summary.highestExpense.description,
            category: summary.highestExpense.category,
          }
        : null,
      highestExpenseCategory: summary.topCategories.join(', ') || null,
    },
    transactions: sameCurrency.map((r) => ({
      id: r.id,
      date: r.date,
      time: r.time,
      description: r.description,
      merchant: r.merchant,
      type: r.type,
      category: r.category,
      amount: a(r.amount),
      currency: r.currency,
      paymentMethod: r.paymentMethod,
      source: r.source,
      account: r.accountName,
      transferDirection: r.transferDirection,
      createdAt: r.createdAt,
    })),
    categoryBreakdown: summary.categories.map((c) => ({
      category: c.category,
      total: a(c.gross),
      refunds: a(c.refunds),
      net: a(c.net),
      share: pct(c.share),
      count: c.count,
      average: a(c.average),
      highest: a(c.max),
      lowest: a(c.min),
    })),
    daily: summary.daily.map((d) => ({
      date: d.date,
      day: WEEKDAY_NAMES[dayOfWeek(d.date)]!,
      income: a(d.income),
      expenses: a(d.expenses),
      refunds: a(d.refunds),
      net: a(d.net),
      count: d.count,
    })),
    income: summary.income_categories.map((c) => {
      const sources = [
        ...new Set(
          sameCurrency
            .filter((r) => r.type === 'INCOME' && (r.category ?? 'Uncategorised') === c.category)
            .map((r) => r.merchant ?? r.description)
            .filter(Boolean),
        ),
      ];
      return {
        category: c.category,
        total: a(c.total),
        count: c.count,
        average: a(c.average),
        highest: a(c.max),
        share: pct(c.share),
        sources: sources.slice(0, 5).join(', '),
      };
    }),
    budgets: { available: budgetRows.length > 0, rows: budgetRows },
    recurring: { rows: input.recurring },
    observations: observations(summary, input),
    excludedForeignCurrency: summary.foreignCurrencyRows.map((r) => ({
      id: r.id,
      date: r.date,
      amount: a(r.amount),
      currency: r.currency,
      description: r.description,
    })),
  };
  return { payload, summary };
}

/** Plain-language observations computed by rules (never by the model). */
function observations(s: Summary, input: BuildInput): string[] {
  const c = input.currency;
  const out: string[] = [];
  if (s.transactionCount === 0) return ['No transactions were recorded in this period.'];
  if (s.categories[0] && s.categories[0].share) {
    out.push(
      `${s.categories[0].category} was the largest expense category at ${formatMoney(s.categories[0].net, c)} (${formatPercent(s.categories[0].share)} of spending).`,
    );
  }
  if (s.savingsRate !== null) {
    out.push(
      s.netCashFlow.gte(0)
        ? `Income exceeded spending by ${formatMoney(s.netCashFlow, c)} - ${formatPercent(s.savingsRate)} of income.`
        : `Spending exceeded income by ${formatMoney(s.netCashFlow.abs(), c)}.`,
    );
  }
  if (input.previous && input.previous.netExpenses.gt(0)) {
    const change = s.netExpenses.minus(input.previous.netExpenses);
    const r = change.div(input.previous.netExpenses);
    out.push(
      `Spending ${change.gte(0) ? 'rose' : 'fell'} ${formatPercent(r.abs())} versus the previous period (${formatMoney(input.previous.netExpenses, c)}).`,
    );
  }
  if (s.highestExpense) {
    out.push(
      `The single largest expense was ${formatMoney(s.highestExpense.amount, c)} (${s.highestExpense.description ?? s.highestExpense.category ?? 'expense'}, ${formatDate(s.highestExpense.date)}).`,
    );
  }
  const exceeded = input.budgetsByMonth.flatMap((b) =>
    b.statuses.filter((x) => x.status === 'Exceeded').map((x) => `${x.category} (${monthLabel(b.month)})`),
  );
  if (exceeded.length) out.push(`Budgets exceeded: ${exceeded.join(', ')}.`);
  if (!s.refunds.isZero()) out.push(`Refunds of ${formatMoney(s.refunds, c)} reduced net spending.`);
  if (!s.transfersOut.isZero())
    out.push(
      `Transfers between accounts (${formatMoney(s.transfersOut, c)}) are excluded from income and expenses.`,
    );
  if (s.foreignCurrencyRows.length)
    out.push(
      `${s.foreignCurrencyRows.length} transaction(s) in other currencies are listed separately and not included in totals.`,
    );
  return out;
}

/** Months overlapping [start, end] (first day of each). */
export function monthsInRange(start: Ymd, end: Ymd): Ymd[] {
  const out: Ymd[] = [];
  for (let m = startOfMonth(start); m <= end; m = addMonths(m, 1)) out.push(m);
  return out;
}

export function clampToRange(d: Ymd, start: Ymd, end: Ymd): Ymd {
  return minYmd(maxYmd(d, start), end);
}

export { endOfMonth, eachDay, money };
