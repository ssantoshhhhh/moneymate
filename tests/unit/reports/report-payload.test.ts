import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildReportPayload,
  ReportIntegrityError,
  reportFileName,
  reportTitle,
} from '../../../src/modules/reports/report-payload.js';
import { samplePayload, sampleRows } from '../../fixtures/report-fixture.js';

describe('report payload', () => {
  const p = samplePayload();

  it('matches the committed Python contract fixture (no drift)', () => {
    const committed = JSON.parse(
      readFileSync('reporting-service/tests/fixtures/sample_payload.json', 'utf8'),
    );
    expect(committed).toEqual(JSON.parse(JSON.stringify(p)));
  });

  it('carries verified totals as decimal strings', () => {
    expect(p.summary).toMatchObject({
      totalIncome: '39500.00',
      totalRefunds: '999.00',
      totalTransfersOut: '5000.00',
    });
    expect(p.summary.netCashFlow).toBe((39500 + 999 - Number(p.summary.totalExpenses)).toFixed(2));
    expect(p.excludedForeignCurrency).toHaveLength(1);
    expect(p.transactions.every((t) => t.currency === 'INR')).toBe(true);
    expect(p.daily).toHaveLength(31);
    expect(p.observations.some((o) => o.includes('Transfers between accounts'))).toBe(true);
  });

  it('refuses to build when rows are not owned by the user', () => {
    const rows = sampleRows();
    expect(() =>
      buildReportPayload({
        reportId: 'x',
        type: 'MONTHLY',
        scope: 'FULL',
        format: 'XLSX',
        start: '2026-12-01',
        end: '2026-12-31',
        today: '2026-12-26',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        userDisplayName: null,
        scopeCategory: null,
        rows,
        ownedIds: new Set(rows.slice(1).map((r) => r.id)),
        previous: null,
        budgetsByMonth: [],
        recurring: [],
        balances: { opening: null, closing: null, note: '' },
        generatedAt: new Date(),
      }),
    ).toThrow(ReportIntegrityError);
  });

  it('names reports', () => {
    expect(reportTitle('MONTHLY', 'FULL', '2026-12-01', '2026-12-31', null)).toBe(
      'December 2026 Financial Report',
    );
    expect(reportFileName('December 2026 Financial Report', 'XLSX')).toBe(
      'December_2026_Financial_Report.xlsx',
    );
    expect(reportTitle('CUSTOM', 'CATEGORY', '2026-11-01', '2026-12-15', 'Food')).toBe(
      '01-11-2026 to 15-12-2026 Food Expense Report',
    );
  });
});
