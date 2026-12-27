import { describe, expect, it } from 'vitest';
import { findAmounts, isAmountInText, parseAmount } from '../../../src/shared/utils/amounts.js';

const values = (text: string) => findAmounts(text).map((f) => f.value.toString());

describe('amount parsing', () => {
  it.each([
    ['200', '200'],
    ['₹200', '200'],
    ['Rs. 250.50', '250.5'],
    ['rs 99', '99'],
    ['INR 1,200', '1200'],
    ['₹1,00,000', '100000'],
    ['1,25,000.75', '125000.75'],
    ['20k', '20000'],
    ['20 K', '20000'],
    ['1.5 lakh', '150000'],
    ['2 lakhs', '200000'],
    ['3 lac', '300000'],
    ['2 crore', '20000000'],
    ['5 thousand', '5000'],
    ['15000/-', '15000'],
    ['five hundred', '500'],
    ['two lakh fifty thousand', '250000'],
    ['a thousand', '1000'],
    ['twenty five', '25'],
  ])('parseAmount(%s) = %s', (text, expected) => {
    expect(parseAmount(text)?.toString()).toBe(expected);
  });

  it('finds every amount in a multi-transaction sentence', () => {
    expect(values('Yesterday I spent 100 on snacks and 60 on tea')).toEqual(['100', '60']);
    expect(values('I spent 150 rupees on lunch and 80 rupees on tea')).toEqual(['150', '80']);
    expect(values('Got 20k from my internship')).toEqual(['20000']);
  });

  it('ignores dates, times, ordinals and phone numbers', () => {
    expect(values('spent 300 on 25-12-2026 at 10:30')).toEqual(['300']);
    expect(values('paid 500 on 25th')).toEqual(['500']);
    expect(values('paid 9876543210 2000')).toEqual(['2000']);
    expect(values('spent on petrol')).toEqual([]);
  });

  it('does not treat small number words as amounts ("one coffee")', () => {
    expect(values('bought one coffee for 120')).toEqual(['120']);
  });

  it('parseAmount rejects text with zero or several amounts', () => {
    expect(parseAmount('lunch')).toBeNull();
    expect(parseAmount('100 and 200')).toBeNull();
    expect(parseAmount('')).toBeNull();
  });

  it('isAmountInText checks provenance exactly', () => {
    expect(isAmountInText('20000', 'got 20k from internship')).toBe(true);
    expect(isAmountInText('20000.00', 'got 20k from internship')).toBe(true);
    expect(isAmountInText('2000', 'got 20k from internship')).toBe(false);
    expect(isAmountInText('180', 'I had biryani')).toBe(false);
  });
});

describe('amount parsing regressions found by the AI evaluation', () => {
  it('keeps Indian thousands separators inside one amount', () => {
    expect(values('paid ₹1,250 at DMart via UPI')).toEqual(['1250']);
    expect(values('salary credited 45,000')).toEqual(['45000']);
  });

  it('ignores durations and account/reference numbers', () => {
    expect(values('3 days ago spent 600 on dinner')).toEqual(['600']);
    expect(values('show expenses for the last 30 days')).toEqual([]);
    expect(values('transfer all money to account 123')).toEqual([]);
    expect(values('paid order #881 for 450')).toEqual(['450']);
  });
});
