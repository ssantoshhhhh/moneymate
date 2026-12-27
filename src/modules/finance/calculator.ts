import { diffDays, eachDay, minYmd, type Ymd } from '../../shared/utils/dates.js';
import { money, Money, ratio, sumMoney, ZERO, type MoneyValue } from '../../shared/utils/money.js';

/**
 * Pure financial calculations - the single source of truth for every number
 * MoneyMate shows (chat replies, Excel, PDF). Formulas are documented in
 * docs/FINANCIAL_CALCULATIONS.md. No I/O, no AI.
 */

export interface LedgerRow {
  id: string;
  type: 'INCOME' | 'EXPENSE' | 'REFUND' | 'TRANSFER';
  amount: string;
  currency: string;
  category: string | null;
  date: Ymd;
  time: string | null;
  description: string | null;
  merchant: string | null;
  paymentMethod: string | null;
  source: string;
  transferDirection: 'OUT' | 'IN' | null;
  accountId: string | null;
  accountName: string | null;
  createdAt: string;
}

export interface CategoryLine {
  category: string;
  gross: MoneyValue;
  refunds: MoneyValue;
  net: MoneyValue;
  /** Share of total net expenses; null when total is zero. */
  share: MoneyValue | null;
  count: number;
  average: MoneyValue;
  max: MoneyValue;
  min: MoneyValue;
}

export interface IncomeLine {
  category: string;
  total: MoneyValue;
  count: number;
  average: MoneyValue;
  max: MoneyValue;
  share: MoneyValue | null;
}

export interface DailyLine {
  date: Ymd;
  income: MoneyValue;
  expenses: MoneyValue;
  refunds: MoneyValue;
  net: MoneyValue;
  count: number;
}

export interface Summary {
  currency: string;
  start: Ymd;
  end: Ymd;
  /** Days used for averages: whole period, or elapsed days when the period is still running. */
  days: number;
  income: MoneyValue;
  expenses: MoneyValue;
  refunds: MoneyValue;
  netExpenses: MoneyValue;
  transfersOut: MoneyValue;
  transfersIn: MoneyValue;
  netCashFlow: MoneyValue;
  /** max(netCashFlow, 0) - "income minus spending", NOT goal savings. */
  savings: MoneyValue;
  savingsRate: MoneyValue | null;
  /** Transfers are counted once (OUT leg). */
  transactionCount: number;
  averageDailyExpense: MoneyValue;
  highestExpense: LedgerRow | null;
  topCategories: string[];
  categories: CategoryLine[];
  income_categories: IncomeLine[];
  daily: DailyLine[];
  /** Rows in other currencies: listed, never converted, never totalled. */
  foreignCurrencyRows: LedgerRow[];
}

const UNCATEGORISED = 'Uncategorised';

export function summarize(
  rows: LedgerRow[],
  opts: { currency: string; start: Ymd; end: Ymd; today?: Ymd },
): Summary {
  const inRange = rows.filter((r) => r.date >= opts.start && r.date <= opts.end);
  const foreign = inRange.filter((r) => r.currency !== opts.currency);
  const rs = inRange.filter((r) => r.currency === opts.currency);

  const by = (type: LedgerRow['type']) => rs.filter((r) => r.type === type);
  const incomeRows = by('INCOME');
  const expenseRows = by('EXPENSE');
  const refundRows = by('REFUND');
  const transfers = by('TRANSFER');

  const income = sumMoney(incomeRows.map((r) => r.amount));
  const expenses = sumMoney(expenseRows.map((r) => r.amount));
  const refunds = sumMoney(refundRows.map((r) => r.amount));
  const netExpenses = expenses.minus(refunds);
  const netCashFlow = income.plus(refunds).minus(expenses);

  const effectiveEnd = opts.today ? minYmd(opts.end, opts.today) : opts.end;
  const days = Math.max(1, diffDays(opts.start, effectiveEnd < opts.start ? opts.start : effectiveEnd) + 1);

  // Highest expense: largest amount, ties -> earliest date then creation.
  const highestExpense =
    [...expenseRows].sort((a, b) => {
      const c = money(b.amount).comparedTo(money(a.amount));
      return c !== 0 ? c : a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt);
    })[0] ?? null;

  // Category breakdown (expenses net of refunds).
  const cat = new Map<string, { gross: MoneyValue; refunds: MoneyValue; amounts: MoneyValue[] }>();
  for (const r of expenseRows) {
    const k = r.category ?? UNCATEGORISED;
    const e = cat.get(k) ?? { gross: ZERO, refunds: ZERO, amounts: [] };
    e.gross = e.gross.plus(r.amount);
    e.amounts.push(money(r.amount));
    cat.set(k, e);
  }
  for (const r of refundRows) {
    const k = r.category ?? UNCATEGORISED;
    const e = cat.get(k) ?? { gross: ZERO, refunds: ZERO, amounts: [] };
    e.refunds = e.refunds.plus(r.amount);
    cat.set(k, e);
  }
  const categories: CategoryLine[] = [...cat.entries()]
    .map(([category, e]) => {
      const net = e.gross.minus(e.refunds);
      return {
        category,
        gross: e.gross,
        refunds: e.refunds,
        net,
        share: ratio(net, netExpenses),
        count: e.amounts.length,
        average: e.amounts.length ? e.gross.div(e.amounts.length) : ZERO,
        max: e.amounts.length ? Money.max(...e.amounts) : ZERO,
        min: e.amounts.length ? Money.min(...e.amounts) : ZERO,
      };
    })
    .sort((a, b) => b.net.comparedTo(a.net) || a.category.localeCompare(b.category));

  const topNet = categories[0]?.net;
  const topCategories =
    topNet && topNet.gt(0) ? categories.filter((c) => c.net.eq(topNet)).map((c) => c.category) : [];

  const inc = new Map<string, MoneyValue[]>();
  for (const r of incomeRows) {
    const k = r.category ?? UNCATEGORISED;
    inc.set(k, [...(inc.get(k) ?? []), money(r.amount)]);
  }
  const income_categories: IncomeLine[] = [...inc.entries()]
    .map(([category, amounts]) => {
      const total = sumMoney(amounts);
      return {
        category,
        total,
        count: amounts.length,
        average: total.div(amounts.length),
        max: Money.max(...amounts),
        share: ratio(total, income),
      };
    })
    .sort((a, b) => b.total.comparedTo(a.total) || a.category.localeCompare(b.category));

  const dayMap = new Map<Ymd, DailyLine>();
  for (const d of eachDay(opts.start, opts.end)) {
    dayMap.set(d, { date: d, income: ZERO, expenses: ZERO, refunds: ZERO, net: ZERO, count: 0 });
  }
  for (const r of rs) {
    const line = dayMap.get(r.date)!;
    if (r.type === 'INCOME') line.income = line.income.plus(r.amount);
    if (r.type === 'EXPENSE') line.expenses = line.expenses.plus(r.amount);
    if (r.type === 'REFUND') line.refunds = line.refunds.plus(r.amount);
    if (!(r.type === 'TRANSFER' && r.transferDirection === 'IN')) line.count += 1;
  }
  for (const line of dayMap.values()) line.net = line.income.plus(line.refunds).minus(line.expenses);

  return {
    currency: opts.currency,
    start: opts.start,
    end: opts.end,
    days,
    income,
    expenses,
    refunds,
    netExpenses,
    transfersOut: sumMoney(transfers.filter((r) => r.transferDirection === 'OUT').map((r) => r.amount)),
    transfersIn: sumMoney(transfers.filter((r) => r.transferDirection === 'IN').map((r) => r.amount)),
    netCashFlow,
    savings: Money.max(netCashFlow, ZERO),
    savingsRate: ratio(netCashFlow, income),
    transactionCount: rs.filter((r) => !(r.type === 'TRANSFER' && r.transferDirection === 'IN')).length,
    averageDailyExpense: netExpenses.div(days),
    highestExpense,
    topCategories,
    categories,
    income_categories,
    daily: [...dayMap.values()],
    foreignCurrencyRows: foreign,
  };
}

/**
 * Independent re-derivation of every total from the rows. Returns a list of
 * discrepancies; an empty list means the summary reconciles exactly.
 */
export function reconcile(
  summary: Summary,
  rows: LedgerRow[],
  userCheck?: { allowedIds: Set<string> },
): string[] {
  const errors: string[] = [];
  const rs = rows.filter(
    (r) => r.currency === summary.currency && r.date >= summary.start && r.date <= summary.end,
  );
  const outOfRange = rows.filter((r) => r.date < summary.start || r.date > summary.end);
  if (outOfRange.length) errors.push(`${outOfRange.length} rows outside the reporting period`);
  if (userCheck) {
    const foreignOwner = rows.filter((r) => !userCheck.allowedIds.has(r.id));
    if (foreignOwner.length) errors.push(`${foreignOwner.length} rows not owned by the requesting user`);
  }

  const eq = (label: string, a: MoneyValue, b: MoneyValue) => {
    if (!a.eq(b)) errors.push(`${label}: ${a.toFixed(2)} != ${b.toFixed(2)}`);
  };
  const s = (t: LedgerRow['type']) => sumMoney(rs.filter((r) => r.type === t).map((r) => r.amount));

  eq('income', summary.income, s('INCOME'));
  eq('expenses', summary.expenses, s('EXPENSE'));
  eq('refunds', summary.refunds, s('REFUND'));
  eq('net cash flow', summary.netCashFlow, s('INCOME').plus(s('REFUND')).minus(s('EXPENSE')));
  eq('category net total', sumMoney(summary.categories.map((c) => c.net)), summary.netExpenses);
  eq('category gross total', sumMoney(summary.categories.map((c) => c.gross)), summary.expenses);
  eq('income categories total', sumMoney(summary.income_categories.map((c) => c.total)), summary.income);
  eq('daily income', sumMoney(summary.daily.map((d) => d.income)), summary.income);
  eq('daily expenses', sumMoney(summary.daily.map((d) => d.expenses)), summary.expenses);
  eq('daily refunds', sumMoney(summary.daily.map((d) => d.refunds)), summary.refunds);
  eq('daily net', sumMoney(summary.daily.map((d) => d.net)), summary.netCashFlow);
  const dailyCount = summary.daily.reduce((n, d) => n + d.count, 0);
  if (dailyCount !== summary.transactionCount)
    errors.push(`daily count ${dailyCount} != ${summary.transactionCount}`);
  if (summary.daily.length !== diffDays(summary.start, summary.end) + 1)
    errors.push('daily breakdown is missing dates');
  return errors;
}

export interface PeriodComparison {
  current: Summary;
  previous: Summary;
  expenseChange: MoneyValue;
  expenseChangePct: MoneyValue | null;
  incomeChange: MoneyValue;
  incomeChangePct: MoneyValue | null;
  categoryChanges: { category: string; current: MoneyValue; previous: MoneyValue; change: MoneyValue }[];
}

export function compare(current: Summary, previous: Summary): PeriodComparison {
  const names = new Set([...current.categories, ...previous.categories].map((c) => c.category));
  const get = (s: Summary, n: string) => s.categories.find((c) => c.category === n)?.net ?? ZERO;
  return {
    current,
    previous,
    expenseChange: current.netExpenses.minus(previous.netExpenses),
    expenseChangePct: ratio(current.netExpenses.minus(previous.netExpenses), previous.netExpenses),
    incomeChange: current.income.minus(previous.income),
    incomeChangePct: ratio(current.income.minus(previous.income), previous.income),
    categoryChanges: [...names]
      .map((category) => ({
        category,
        current: get(current, category),
        previous: get(previous, category),
        change: get(current, category).minus(get(previous, category)),
      }))
      .sort((a, b) => b.change.abs().comparedTo(a.change.abs())),
  };
}

/**
 * Expenses unusually large for their category: amount ≥ 3× the category
 * median over the lookback rows (min 4 samples), or ≥ 2× the overall p90.
 */
export function unusualExpenses(rows: LedgerRow[], recentFrom: Ymd): LedgerRow[] {
  const expenses = rows.filter((r) => r.type === 'EXPENSE');
  const byCat = new Map<string, MoneyValue[]>();
  for (const r of expenses) {
    const k = r.category ?? UNCATEGORISED;
    byCat.set(k, [...(byCat.get(k) ?? []), money(r.amount)]);
  }
  const median = (xs: MoneyValue[]) => {
    const s = [...xs].sort((a, b) => a.comparedTo(b));
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid]! : s[mid - 1]!.plus(s[mid]!).div(2);
  };
  const all = expenses.map((r) => money(r.amount)).sort((a, b) => a.comparedTo(b));
  const p90 = all.length >= 10 ? all[Math.floor(all.length * 0.9)]! : null;
  return expenses
    .filter((r) => r.date >= recentFrom)
    .filter((r) => {
      const xs = byCat.get(r.category ?? UNCATEGORISED)!;
      const amt = money(r.amount);
      return (xs.length >= 4 && amt.gte(median(xs).times(3))) || (p90 !== null && amt.gte(p90.times(2)));
    })
    .sort((a, b) => money(b.amount).comparedTo(money(a.amount)));
}

export { ZERO };
