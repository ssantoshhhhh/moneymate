import { describe, expect, it } from 'vitest';
import { guessCategory } from '../../../src/modules/categories/category-keywords.js';
import { interpretRuleBased } from '../../../src/modules/ai/rule-based.interpreter.js';
import {
  SYSTEM_EXPENSE_CATEGORIES,
  SYSTEM_INCOME_CATEGORIES,
} from '../../../src/shared/constants/categories.js';

const expense = (text: string) => guessCategory(text, 'EXPENSE');

describe('guessCategory: food and drinks', () => {
  it.each([
    'Spent 26 on Soda via UPI',
    'cold drink 40',
    'coke 20',
    '7up 25',
    'thums up 40',
    'butter milk 15',
    'buttermilk 15',
    'chaas 20',
    'masala chaas 30',
    'lassi 50',
    'ice cream 60',
    'ice creams 120',
    'kulfi 30',
    'gulab jamun 80',
    'sweets 300',
    'pani puri 40',
    'golgappe 30',
    'vada pav 25',
    'pav bhaji 120',
    'idli 40',
    'paneer butter masala 220',
    'chole bhature 140',
    'sandwiches 160',
    'french fries 99',
    'maggi 30',
    'sugarcane juice 30',
    'nimbu pani 20',
    'coconut water 50',
    'water bottle 20',
    'dominos 450',
    "domino's 450",
    'starbucks 350',
    'chips and kurkure 40',
    'kal mithai 200 diye',
  ])('"%s" -> Food', (text) => {
    expect(expense(text)).toBe('Food');
  });

  it('a longer food phrase beats a keyword of an earlier category inside it', () => {
    expect(expense('badam milk 40')).toBe('Food'); // not Groceries "milk"
    expect(expense('milk shake 80')).toBe('Food');
    expect(expense('fried rice 150')).toBe('Food'); // not Groceries "rice"
    expect(expense('curd rice 60')).toBe('Food');
    expect(expense('restaurant bill 900')).toBe('Food'); // not Bills "bill"
    expect(expense('dairy milk 50')).toBe('Food');
    expect(expense('swiggy instamart 600')).toBe('Groceries'); // not Food "swiggy"
  });

  it('keeps existing categories and order', () => {
    expect(expense('milk 30')).toBe('Groceries');
    expect(expense('rice 5kg 400')).toBe('Groceries');
    expect(expense('electricity bill 1200')).toBe('Bills');
    expect(expense('tea at hotel')).toBe('Food'); // Food is listed before Travel
    expect(expense('lunch at dmart')).toBe('Groceries');
    expect(expense('petrol 500')).toBe('Transportation');
    expect(expense('netflix 199')).toBe('Subscriptions');
    expect(guessCategory('got salary', 'INCOME')).toBe('Salary');
  });

  it('matches whole words only', () => {
    expect(expense('scoke 20')).toBeNull();
    expect(expense('teapot 300')).toBeNull();
    expect(expense('unknown thing 50')).toBeNull();
  });
});

describe('rule-based interpreter: food expenses no longer need confirmation', () => {
  it('records "Spent 26 on Soda via UPI" as Food with full confidence', () => {
    const r = interpretRuleBased({
      source: 'TEXT',
      text: 'Spent 26 on Soda via UPI',
      today: '2026-12-29',
      localTime: '19:33',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      categories: { expense: [...SYSTEM_EXPENSE_CATEGORIES], income: [...SYSTEM_INCOME_CATEGORIES] },
      accounts: [],
      pending: null,
      recent: [],
    });
    expect(r.transactions[0]).toMatchObject({
      amount: '26.00',
      type: 'EXPENSE',
      category: 'Food',
      payment_method: 'UPI',
    });
    expect(r.confidence).toBeGreaterThanOrEqual(0.7);
    expect(r.requires_confirmation).toBe(false);
  });
});
