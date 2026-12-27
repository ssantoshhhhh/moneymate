import { describe, expect, it } from 'vitest';
import {
  formatMoney,
  formatPercent,
  money,
  ratio,
  sumMoney,
  toAmountString,
} from '../../../src/shared/utils/money.js';

describe('money', () => {
  it('adds exactly (no float drift)', () => {
    expect(sumMoney(['0.1', '0.2']).toString()).toBe('0.3');
    expect(sumMoney(Array.from({ length: 1000 }, () => '0.01')).toString()).toBe('10');
  });

  it('formats with Indian grouping and drops .00 for whole amounts', () => {
    expect(formatMoney('100000')).toBe('₹1,00,000');
    expect(formatMoney('1250.5')).toBe('₹1,250.50');
    expect(formatMoney('35000')).toBe('₹35,000');
    expect(formatMoney('12345678.9')).toBe('₹1,23,45,678.90');
    expect(formatMoney('-500')).toBe('-₹500');
  });

  it('formats other currencies', () => {
    expect(formatMoney('1234.5', 'USD')).toBe('$1,234.50');
  });

  it('serialises amounts with two decimals', () => {
    expect(toAmountString('200')).toBe('200.00');
    expect(toAmountString('0.125')).toBe('0.12'); // banker's rounding
  });

  it('ratio is null when the denominator is zero', () => {
    expect(ratio(money(5), money(0))).toBeNull();
    expect(formatPercent(ratio(money(1), money(3)))).toBe('33%');
    expect(formatPercent(null)).toBe('n/a');
  });
});
