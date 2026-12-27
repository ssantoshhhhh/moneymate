import {
  addDays,
  addMonths,
  endOfMonth,
  isValidYmd,
  monthLabel,
  startOfMonth,
  type Ymd,
} from '../../shared/utils/dates.js';
import { formatMoney, formatPercent, money, Money, type MoneyValue } from '../../shared/utils/money.js';
import type { Logger } from '../../shared/utils/logger.js';
import type { AiProvider, InsightToolbox, ToolDefinition } from '../ai/ai.provider.js';
import { compare, summarize, unusualExpenses, type Summary } from '../finance/calculator.js';
import type { FinanceService } from '../finance/finance.service.js';

const MAX_RANGE_DAYS = 731;

const dateRange = {
  type: 'object',
  additionalProperties: false,
  required: ['start_date', 'end_date'],
  properties: {
    start_date: { type: 'string', description: 'YYYY-MM-DD' },
    end_date: { type: 'string', description: 'YYYY-MM-DD (inclusive)' },
  },
};

export const INSIGHT_TOOLS: ToolDefinition[] = [
  {
    name: 'get_period_summary',
    description:
      'Income, expenses, refunds, net cash flow, savings rate, transaction count and top category for a date range.',
    parameters: dateRange,
  },
  {
    name: 'get_category_breakdown',
    description: 'Net spending per expense category with share of total for a date range.',
    parameters: dateRange,
  },
  {
    name: 'get_monthly_trend',
    description:
      'Income, expenses and net cash flow for each of the last N calendar months (including the current month so far).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['months'],
      properties: { months: { type: 'integer', description: '1-12' } },
    },
  },
  {
    name: 'compare_periods',
    description: 'Compare two date ranges: change in expenses, income and per-category spending.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['current_start', 'current_end', 'previous_start', 'previous_end'],
      properties: {
        current_start: { type: 'string' },
        current_end: { type: 'string' },
        previous_start: { type: 'string' },
        previous_end: { type: 'string' },
      },
    },
  },
  {
    name: 'get_top_expenses',
    description: 'Largest individual expenses in a date range.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['start_date', 'end_date', 'limit'],
      properties: {
        start_date: { type: 'string' },
        end_date: { type: 'string' },
        limit: { type: 'integer', description: '1-10' },
      },
    },
  },
  {
    name: 'get_unusual_expenses',
    description:
      "Expenses in the last 30 days that are unusually large compared with the user's history (last 6 months).",
    parameters: { type: 'object', additionalProperties: false, required: [], properties: {} },
  },
];

const fmtAmt = (v: MoneyValue) => v.toDecimalPlaces(2).toFixed(2);

function summaryFacts(s: Summary) {
  return {
    period: `${s.start} to ${s.end}`,
    income: fmtAmt(s.income),
    expenses: fmtAmt(s.netExpenses),
    refunds: fmtAmt(s.refunds),
    net_cash_flow: fmtAmt(s.netCashFlow),
    savings_rate_percent: s.savingsRate ? s.savingsRate.times(100).toDecimalPlaces(0).toString() : null,
    transactions: s.transactionCount,
    top_category: s.topCategories[0] ?? null,
    average_daily_expense: fmtAmt(s.averageDailyExpense),
  };
}

/**
 * Grounded financial Q&A. The model only sees results of read-only,
 * user-scoped tools; every number in its answer must appear in those results,
 * otherwise a deterministic answer is sent instead.
 */
export class InsightsService {
  constructor(
    private readonly finance: FinanceService,
    private readonly ai: AiProvider,
    private readonly logger: Logger,
  ) {}

  toolbox(userId: string, currency: string, today: Ymd): InsightToolbox {
    const range = (a: unknown, b: unknown): [Ymd, Ymd] => {
      const s = typeof a === 'string' && isValidYmd(a) ? a : startOfMonth(today);
      let e = typeof b === 'string' && isValidYmd(b) ? b : today;
      if (e < s) e = s;
      if (addDays(s, MAX_RANGE_DAYS) < e) return [addDays(e, -MAX_RANGE_DAYS), e];
      return [s, e];
    };
    return {
      definitions: INSIGHT_TOOLS,
      execute: async (name, rawArgs) => {
        const args = (rawArgs ?? {}) as Record<string, unknown>;
        switch (name) {
          case 'get_period_summary': {
            const [s, e] = range(args.start_date, args.end_date);
            return summaryFacts((await this.finance.summary(userId, currency, s, e, today)).summary);
          }
          case 'get_category_breakdown': {
            const [s, e] = range(args.start_date, args.end_date);
            const { summary } = await this.finance.summary(userId, currency, s, e, today);
            return summary.categories.map((c) => ({
              category: c.category,
              spent: fmtAmt(c.net),
              share_percent: c.share ? c.share.times(100).toDecimalPlaces(0).toString() : null,
              count: c.count,
            }));
          }
          case 'get_monthly_trend': {
            const n = Math.min(Math.max(Number(args.months) || 3, 1), 12);
            return this.monthlyTrend(userId, currency, today, n);
          }
          case 'compare_periods': {
            const [cs, ce] = range(args.current_start, args.current_end);
            const [ps, pe] = range(args.previous_start, args.previous_end);
            const [cur, prev] = await Promise.all([
              this.finance.summary(userId, currency, cs, ce, today),
              this.finance.summary(userId, currency, ps, pe, today),
            ]);
            const c = compare(cur.summary, prev.summary);
            return {
              current: summaryFacts(cur.summary),
              previous: summaryFacts(prev.summary),
              expense_change: fmtAmt(c.expenseChange),
              expense_change_percent: c.expenseChangePct
                ? c.expenseChangePct.times(100).toDecimalPlaces(0).toString()
                : null,
              category_changes: c.categoryChanges.slice(0, 6).map((x) => ({
                category: x.category,
                current: fmtAmt(x.current),
                previous: fmtAmt(x.previous),
                change: fmtAmt(x.change),
              })),
            };
          }
          case 'get_top_expenses': {
            const [s, e] = range(args.start_date, args.end_date);
            const limit = Math.min(Math.max(Number(args.limit) || 5, 1), 10);
            const rows = await this.finance.ledger(userId, s, e, { types: ['EXPENSE'] });
            return rows
              .filter((r) => r.currency === currency)
              .sort((a, b) => money(b.amount).comparedTo(money(a.amount)))
              .slice(0, limit)
              .map((r) => ({
                date: r.date,
                amount: fmtAmt(money(r.amount)),
                category: r.category,
                description: r.description,
              }));
          }
          case 'get_unusual_expenses': {
            const rows = await this.finance.ledger(userId, addMonths(today, -6), today, {
              types: ['EXPENSE'],
            });
            return unusualExpenses(
              rows.filter((r) => r.currency === currency),
              addDays(today, -29),
            )
              .slice(0, 5)
              .map((r) => ({
                date: r.date,
                amount: fmtAmt(money(r.amount)),
                category: r.category,
                description: r.description,
              }));
          }
          default:
            return { error: `unknown tool ${name}` };
        }
      },
    };
  }

  async monthlyTrend(userId: string, currency: string, today: Ymd, months: number) {
    const out = [];
    for (let i = months - 1; i >= 0; i--) {
      const start = addMonths(startOfMonth(today), -i);
      const end = endOfMonth(start);
      const { summary } = await this.finance.summary(userId, currency, start, end, today);
      out.push({
        month: monthLabel(start),
        income: fmtAmt(summary.income),
        expenses: fmtAmt(summary.netExpenses),
        net_cash_flow: fmtAmt(summary.netCashFlow),
        top_category: summary.topCategories[0] ?? null,
      });
    }
    return out;
  }

  async answer(
    userId: string,
    currency: string,
    today: Ymd,
    question: string,
  ): Promise<{ text: string; grounded: 'ai' | 'deterministic' }> {
    const tools = this.toolbox(userId, currency, today);
    try {
      const res = await this.ai.answerInsight(question, { today, currency }, tools);
      const unsupported = unsupportedNumbers(res.answer, res.toolResults, today);
      if (res.toolResults.length > 0 && unsupported.length === 0) return { text: res.answer, grounded: 'ai' };
      this.logger.warn(
        { unsupported: unsupported.length, tools: res.toolResults.length },
        'insight answer failed grounding check',
      );
    } catch (err) {
      this.logger.info(
        { err: err instanceof Error ? err.message : String(err) },
        'AI insights unavailable - using deterministic insights',
      );
    }
    return { text: await this.deterministic(userId, currency, today), grounded: 'deterministic' };
  }

  /** Rule-based insights: trend, biggest category and its change, unusual expenses, a suggestion. */
  async deterministic(userId: string, currency: string, today: Ymd): Promise<string> {
    const thisStart = startOfMonth(today);
    const lastStart = addMonths(thisStart, -1);
    const rows = await this.finance.ledger(userId, addMonths(thisStart, -5), today);
    const cur = summarize(rows, { currency, start: thisStart, end: endOfMonth(thisStart), today });
    const prev = summarize(rows, { currency, start: lastStart, end: endOfMonth(lastStart) });
    if (cur.transactionCount + prev.transactionCount === 0) {
      return "I don't have enough data yet to spot patterns. Keep recording your expenses for a couple of weeks and ask me again!";
    }
    const lines: string[] = ['📊 *Your spending insights*', ''];
    lines.push(
      `This month so far: ${formatMoney(cur.netExpenses, currency)} spent, ${formatMoney(cur.income, currency)} received.`,
    );
    lines.push(
      `Last month (${monthLabel(lastStart)}): ${formatMoney(prev.netExpenses, currency)} spent, ${formatMoney(prev.income, currency)} received.`,
    );

    const top = cur.categories[0] ?? prev.categories[0];
    if (top) {
      const src = cur.categories[0] ? cur : prev;
      lines.push(
        `Biggest category: *${top.category}* at ${formatMoney(top.net, currency)} (${formatPercent(top.share)} of spending${src === prev ? ' last month' : ''}).`,
      );
    }
    const changes = compare(cur, prev).categoryChanges.filter((c) => c.previous.gt(0) && c.change.gt(0));
    if (changes[0])
      lines.push(
        `${changes[0].category} is up by ${formatMoney(changes[0].change, currency)} compared with last month.`,
      );

    const unusual = unusualExpenses(
      rows.filter((r) => r.currency === currency),
      addDays(today, -29),
    );
    if (unusual[0])
      lines.push(
        `Unusual: ${formatMoney(unusual[0].amount, currency)} on ${unusual[0].description ?? unusual[0].category ?? 'an expense'} (${unusual[0].date.split('-').reverse().join('-')}).`,
      );

    if (cur.savingsRate !== null)
      lines.push(`You've kept ${formatPercent(cur.savingsRate)} of this month's income so far.`);
    lines.push('');
    if (top)
      lines.push(
        `💡 Tip: set a budget for ${top.category} ("Set my ${top.category.toLowerCase()} budget to …") and I'll alert you at 50%, 80% and 100%.`,
      );
    return lines.join('\n');
  }
}

/**
 * Numbers in `answer` that do not appear in any tool result. Rounded
 * variants (whole rupees, whole percent) are accepted; dates, years and small
 * counts (≤ 12, e.g. "3 months") are ignored.
 */
export function unsupportedNumbers(answer: string, toolResults: unknown[], today: Ymd): string[] {
  const allowed = new Set<string>();
  const add = (v: string) => {
    const d = money(v);
    allowed.add(d.toString());
    for (const v of [d, d.abs()]) {
      allowed.add(v.toString());
      allowed.add(v.toDecimalPlaces(0, Money.ROUND_FLOOR).toString());
      allowed.add(v.toDecimalPlaces(0, Money.ROUND_CEIL).toString());
      allowed.add(v.toDecimalPlaces(1, Money.ROUND_HALF_UP).toString());
    }
  };
  const walk = (x: unknown) => {
    if (typeof x === 'number') add(String(x));
    else if (typeof x === 'string') for (const m of x.matchAll(/-?\d+(?:\.\d+)?/g)) add(m[0]);
    else if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') Object.values(x).forEach(walk);
  };
  toolResults.forEach(walk);
  const year = Number(today.slice(0, 4));

  const cleaned = answer
    .replace(/\b\d{1,2}-\d{1,2}-\d{4}\b|\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/(\d),(?=\d)/g, '$1');
  const bad: string[] = [];
  for (const m of cleaned.matchAll(/\d+(?:\.\d+)?/g)) {
    const n = money(m[0]);
    if (n.lte(12) || (n.gte(year - 5) && n.lte(year + 5) && n.isInteger())) continue;
    if (!allowed.has(n.toString())) bad.push(m[0]);
  }
  return bad;
}
