import { describe, expect, it } from 'vitest';
import {
  compare,
  reconcile,
  summarize,
  unusualExpenses,
  type LedgerRow,
} from '../../../src/modules/finance/calculator.js';
import { sumMoney } from '../../../src/shared/utils/money.js';

let n = 0;
function row(p: Partial<LedgerRow> & Pick<LedgerRow, 'type' | 'amount' | 'date'>): LedgerRow {
  n += 1;
  return {
    id: `t${n}`,
    currency: 'INR',
    category: p.type === 'TRANSFER' ? null : p.type === 'INCOME' ? 'Salary' : 'Food',
    time: null,
    description: null,
    merchant: null,
    paymentMethod: null,
    source: 'TEXT',
    transferDirection: null,
    accountId: null,
    accountName: null,
    createdAt: `2026-12-01T00:00:${String(n % 60).padStart(2, '0')}Z`,
    ...p,
  };
}

const period = { currency: 'INR', start: '2026-12-01', end: '2026-12-31' };

describe('summarize', () => {
  const rows = [
    row({ type: 'INCOME', amount: '35000', date: '2026-12-01' }),
    row({ type: 'EXPENSE', amount: '200', date: '2026-12-02', category: 'Food', description: 'Lunch' }),
    row({ type: 'EXPENSE', amount: '1200', date: '2026-12-02', category: 'Groceries' }),
    row({ type: 'EXPENSE', amount: '15000', date: '2026-12-05', category: 'Rent' }),
    row({ type: 'REFUND', amount: '200', date: '2026-12-06', category: 'Groceries' }),
    row({ type: 'TRANSFER', amount: '5000', date: '2026-12-07', transferDirection: 'OUT', accountId: 'a' }),
    row({ type: 'TRANSFER', amount: '5000', date: '2026-12-07', transferDirection: 'IN', accountId: 'b' }),
    row({ type: 'EXPENSE', amount: '99.99', date: '2026-12-08', currency: 'USD' }),
  ];
  const s = summarize(rows, period);

  it('computes totals with refunds netted and transfers excluded', () => {
    expect(s.income.toString()).toBe('35000');
    expect(s.expenses.toString()).toBe('16400');
    expect(s.refunds.toString()).toBe('200');
    expect(s.netExpenses.toString()).toBe('16200');
    expect(s.netCashFlow.toString()).toBe('18800'); // 35000 + 200 - 16400; transfer does not change it
    expect(s.transfersOut.toString()).toBe('5000');
    expect(s.transfersIn.toString()).toBe('5000');
    expect(s.savingsRate!.toFixed(4)).toBe('0.5371');
  });

  it('counts a transfer once and excludes foreign currency rows', () => {
    expect(s.transactionCount).toBe(6);
    expect(s.foreignCurrencyRows.map((r) => r.amount)).toEqual(['99.99']);
  });

  it('builds a category breakdown net of refunds that sums to net expenses', () => {
    const g = s.categories.find((c) => c.category === 'Groceries')!;
    expect(g.gross.toString()).toBe('1200');
    expect(g.net.toString()).toBe('1000');
    expect(s.categories[0]!.category).toBe('Rent');
    expect(sumMoney(s.categories.map((c) => c.net)).eq(s.netExpenses)).toBe(true);
    expect(s.topCategories).toEqual(['Rent']);
  });

  it('includes every day of the period in the daily breakdown', () => {
    expect(s.daily).toHaveLength(31);
    expect(s.daily.find((d) => d.date === '2026-12-03')!.count).toBe(0);
    expect(s.daily.find((d) => d.date === '2026-12-07')!.count).toBe(1);
  });

  it('picks the highest expense and averages per day', () => {
    expect(s.highestExpense!.amount).toBe('15000');
    expect(s.averageDailyExpense.toFixed(2)).toBe('522.58'); // 16200 / 31
  });

  it('uses elapsed days for a running period', () => {
    expect(summarize(rows, { ...period, today: '2026-12-10' }).days).toBe(10);
  });

  it('reconciles exactly', () => {
    expect(
      reconcile(
        s,
        rows.filter((r) => r.currency === 'INR'),
      ),
    ).toEqual([]);
  });

  it('detects tampering, out-of-range rows and foreign ownership', () => {
    const tampered = { ...s, income: s.income.plus('0.01') };
    expect(reconcile(tampered, rows)).toContain('income: 35000.01 != 35000.00');
    expect(reconcile(s, [...rows, row({ type: 'EXPENSE', amount: '1', date: '2026-11-30' })])).toContain(
      '1 rows outside the reporting period',
    );
    expect(reconcile(s, rows, { allowedIds: new Set(['t1']) }).some((e) => e.includes('not owned'))).toBe(
      true,
    );
  });

  it('handles an empty period', () => {
    const e = summarize([], period);
    expect(e.transactionCount).toBe(0);
    expect(e.savingsRate).toBeNull();
    expect(e.highestExpense).toBeNull();
    expect(e.daily).toHaveLength(31);
    expect(reconcile(e, [])).toEqual([]);
  });
});

describe('property: random ledgers always reconcile', () => {
  it('holds for 200 random ledgers', () => {
    let seed = 42;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const types = ['INCOME', 'EXPENSE', 'REFUND', 'TRANSFER'] as const;
    const cats = ['Food', 'Rent', 'Bills', null];
    for (let i = 0; i < 200; i++) {
      const rows: LedgerRow[] = [];
      for (let j = 0; j < Math.floor(rand() * 60); j++) {
        const type = types[Math.floor(rand() * 4)]!;
        const amount = (Math.floor(rand() * 10_000_000) / 100).toFixed(2);
        const date = `2026-12-${String(1 + Math.floor(rand() * 31)).padStart(2, '0')}`;
        if (type === 'TRANSFER') {
          rows.push(
            row({ type, amount, date, transferDirection: 'OUT' }),
            row({ type, amount, date, transferDirection: 'IN' }),
          );
        } else
          rows.push(
            row({
              type,
              amount,
              date,
              category: type === 'INCOME' ? 'Salary' : cats[Math.floor(rand() * 4)]!,
            }),
          );
      }
      const s = summarize(rows, period);
      expect(reconcile(s, rows)).toEqual([]);
      // Transfers never change cash flow; refunds never increase income.
      const withoutTransfers = summarize(
        rows.filter((r) => r.type !== 'TRANSFER'),
        period,
      );
      expect(withoutTransfers.netCashFlow.eq(s.netCashFlow)).toBe(true);
      expect(withoutTransfers.income.eq(s.income)).toBe(true);
    }
  });
});

describe('compare & unusual', () => {
  it('compares two periods', () => {
    const cur = summarize([row({ type: 'EXPENSE', amount: '1500', date: '2026-12-02' })], period);
    const prev = summarize([row({ type: 'EXPENSE', amount: '1000', date: '2026-11-02' })], {
      currency: 'INR',
      start: '2026-11-01',
      end: '2026-11-30',
    });
    const c = compare(cur, prev);
    expect(c.expenseChange.toString()).toBe('500');
    expect(c.expenseChangePct!.toString()).toBe('0.5');
    expect(c.categoryChanges[0]).toMatchObject({ category: 'Food' });
  });

  it('flags expenses far above the category median', () => {
    const rows = [100, 120, 90, 110, 105, 2000].map((a, i) =>
      row({ type: 'EXPENSE', amount: String(a), date: `2026-12-${String(10 + i).padStart(2, '0')}` }),
    );
    expect(unusualExpenses(rows, '2026-12-01').map((r) => r.amount)).toEqual(['2000']);
  });
});
