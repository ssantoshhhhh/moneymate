import { Decimal as DecimalBase } from 'decimal.js';

/**
 * Decimal arithmetic for money. Never use JS `number` for amounts.
 * Precision 34 (IEEE 754 decimal128), banker's rounding for display.
 */
export const Money = DecimalBase.clone({ precision: 34, rounding: DecimalBase.ROUND_HALF_EVEN });
export type MoneyValue = InstanceType<typeof Money>;

export const ZERO = new Money(0);

export function money(value: string | number | { toString(): string }): MoneyValue {
  return new Money(typeof value === 'object' ? value.toString() : value);
}

export function sumMoney(values: Iterable<MoneyValue | string | { toString(): string }>): MoneyValue {
  let total = ZERO;
  for (const v of values) total = total.plus(typeof v === 'string' ? v : v.toString());
  return total;
}

/** Fixed 2-decimal string, the wire format for amounts ("1234.50"). */
export function toAmountString(value: MoneyValue | string): string {
  return money(value).toDecimalPlaces(2, Money.ROUND_HALF_EVEN).toFixed(2);
}

const formatters = new Map<string, Intl.NumberFormat>();

/**
 * Human formatting with Indian digit grouping: ₹1,00,000 / ₹1,250.50.
 * Whole amounts are shown without decimals.
 */
export function formatMoney(value: MoneyValue | string, currency = 'INR'): string {
  const d = money(value).toDecimalPlaces(2, Money.ROUND_HALF_EVEN);
  const whole = d.isInteger();
  const key = `${currency}:${whole}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency,
      minimumFractionDigits: whole ? 0 : 2,
      maximumFractionDigits: 2,
    });
    formatters.set(key, f);
  }
  // Intl takes a string to avoid float conversion of large values.
  return f.format(d.toFixed(2) as unknown as number);
}

/** Percentage of part/whole, or null when whole is zero. */
export function ratio(part: MoneyValue, whole: MoneyValue): MoneyValue | null {
  return whole.isZero() ? null : part.div(whole);
}

export function formatPercent(r: MoneyValue | null, decimals = 0): string {
  if (r === null) return 'n/a';
  return `${r.times(100).toDecimalPlaces(decimals, Money.ROUND_HALF_EVEN).toFixed(decimals)}%`;
}
