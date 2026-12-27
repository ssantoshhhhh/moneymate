import { describe, expect, it } from 'vitest';
import { unsupportedNumbers } from '../../../src/modules/insights/insights.service.js';

const tools = [
  { expenses: '18500.00', income: '35000.00', share_percent: '32', top_category: 'Food' },
  [{ month: 'November 2026', expenses: '15250.50' }],
];

describe('insight grounding check', () => {
  it('accepts numbers that come from tool results (rounded or formatted)', () => {
    expect(
      unsupportedNumbers(
        'You spent ₹18,500 of ₹35,000; Food is 32% of spending, up from ₹15,250.50 (₹15,251).',
        tools,
        '2026-12-26',
      ),
    ).toEqual([]);
  });

  it('rejects invented numbers', () => {
    expect(unsupportedNumbers('You could save ₹4,200 a month.', tools, '2026-12-26')).toEqual(['4200']);
  });

  it('ignores small counts, years and dates', () => {
    expect(
      unsupportedNumbers('Over the last 3 months of 2026 (since 01-10-2026)…', tools, '2026-12-26'),
    ).toEqual([]);
  });
});
