import type { BudgetStatus } from '../../src/modules/budgets/budget.service.js';
import type { LedgerRow } from '../../src/modules/finance/calculator.js';
import { buildReportPayload, type ReportPayload } from '../../src/modules/reports/report-payload.js';
import { money } from '../../src/shared/utils/money.js';

/** Deterministic December 2026 ledger used by the Node<->Python contract tests. */
export function sampleRows(): LedgerRow[] {
  const rows: LedgerRow[] = [];
  let i = 0;
  const add = (p: Partial<LedgerRow> & Pick<LedgerRow, 'type' | 'amount' | 'date'>) => {
    i += 1;
    rows.push({
      id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
      currency: 'INR',
      category: null,
      time: null,
      description: null,
      merchant: null,
      paymentMethod: null,
      source: 'TEXT',
      transferDirection: null,
      accountId: null,
      accountName: null,
      createdAt: `${p.date}T10:${String(i % 60).padStart(2, '0')}:00.000Z`,
      ...p,
    });
  };
  add({
    type: 'INCOME',
    amount: '35000.00',
    date: '2026-12-01',
    category: 'Salary',
    description: 'Salary',
    merchant: 'Acme Corp',
  });
  add({
    type: 'INCOME',
    amount: '4500.00',
    date: '2026-12-12',
    category: 'Freelancing',
    description: 'Logo design',
  });
  add({
    type: 'EXPENSE',
    amount: '15000.00',
    date: '2026-12-01',
    category: 'Rent',
    description: 'Rent',
    paymentMethod: 'BANK_TRANSFER',
  });
  for (let d = 1; d <= 26; d++) {
    const day = `2026-12-${String(d).padStart(2, '0')}`;
    add({
      type: 'EXPENSE',
      amount: String(150 + (d % 5) * 30) + '.00',
      date: day,
      category: 'Food',
      description: 'Lunch',
      paymentMethod: 'UPI',
      time: '13:15',
    });
    if (d % 3 === 0)
      add({ type: 'EXPENSE', amount: '60.00', date: day, category: 'Transportation', description: 'Auto' });
  }
  add({
    type: 'EXPENSE',
    amount: '1240.50',
    date: '2026-12-07',
    category: 'Groceries',
    description: 'DMart',
    merchant: 'DMart',
    source: 'RECEIPT',
  });
  add({
    type: 'EXPENSE',
    amount: '2999.00',
    date: '2026-12-14',
    category: 'Shopping',
    description: 'Jacket',
    merchant: 'Myntra',
  });
  add({
    type: 'REFUND',
    amount: '999.00',
    date: '2026-12-18',
    category: 'Shopping',
    description: 'Returned shoes',
    merchant: 'Myntra',
  });
  add({
    type: 'EXPENSE',
    amount: '649.00',
    date: '2026-12-05',
    category: 'Subscriptions',
    description: 'Netflix',
    source: 'RECURRING',
  });
  add({
    type: 'TRANSFER',
    amount: '5000.00',
    date: '2026-12-10',
    transferDirection: 'OUT',
    accountName: 'HDFC',
    description: 'To savings',
  });
  add({
    type: 'TRANSFER',
    amount: '5000.00',
    date: '2026-12-10',
    transferDirection: 'IN',
    accountName: 'Savings',
    description: 'To savings',
  });
  add({
    type: 'EXPENSE',
    amount: '25.00',
    date: '2026-12-20',
    currency: 'USD',
    category: 'Subscriptions',
    description: 'App store',
  });
  return rows;
}

export function samplePayload(opts: { empty?: boolean } = {}): ReportPayload {
  const rows = opts.empty ? [] : sampleRows();
  const budgets: BudgetStatus[] = opts.empty
    ? []
    : [
        {
          budgetId: 'b1',
          categoryId: null,
          category: 'Overall',
          amount: money(30000),
          spent: money(26000),
          remaining: money(4000),
          utilisation: money('0.8667'),
          status: 'Near limit',
        },
        {
          budgetId: 'b2',
          categoryId: 'c1',
          category: 'Shopping',
          amount: money(1500),
          spent: money(2000),
          remaining: money(-500),
          utilisation: money('1.3333'),
          status: 'Exceeded',
        },
      ];
  return buildReportPayload({
    reportId: opts.empty ? 'fixture-empty' : 'fixture-december',
    type: 'MONTHLY',
    scope: 'FULL',
    format: 'XLSX',
    start: '2026-12-01',
    end: '2026-12-31',
    today: '2026-12-26',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    userDisplayName: 'Asha Verma',
    scopeCategory: null,
    rows,
    ownedIds: new Set(rows.map((r) => r.id)),
    previous: null,
    budgetsByMonth: [{ month: '2026-12-01', statuses: budgets }],
    recurring: opts.empty
      ? []
      : [
          {
            description: 'Rent',
            category: 'Rent',
            type: 'EXPENSE',
            amount: '15000.00',
            frequency: 'monthly on day 1',
            nextPaymentDate: '2027-01-01',
            status: 'ACTIVE',
            mode: 'REMIND',
          },
          {
            description: 'Netflix',
            category: 'Subscriptions',
            type: 'EXPENSE',
            amount: '649.00',
            frequency: 'monthly on day 5',
            nextPaymentDate: '2027-01-05',
            status: 'ACTIVE',
            mode: 'AUTO',
          },
        ],
    balances: {
      opening: null,
      closing: null,
      note: 'Not available - no accounts with opening balances are set up.',
    },
    generatedAt: new Date('2026-12-26T18:30:00.000Z'),
  }).payload;
}
