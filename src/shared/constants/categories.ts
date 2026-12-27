/**
 * System categories. Seeded once (user_id = NULL) and visible to every user.
 * Users can add custom categories on top of these.
 */
export const SYSTEM_EXPENSE_CATEGORIES = [
  'Food',
  'Transportation',
  'Shopping',
  'Entertainment',
  'Education',
  'Healthcare',
  'Bills',
  'Rent',
  'Travel',
  'Subscriptions',
  'Personal Care',
  'Groceries',
  'Other',
] as const;

export const SYSTEM_INCOME_CATEGORIES = [
  'Salary',
  'Freelancing',
  'Business',
  'Investments',
  'Gifts',
  'Other',
] as const;

export type SystemExpenseCategory = (typeof SYSTEM_EXPENSE_CATEGORIES)[number];
export type SystemIncomeCategory = (typeof SYSTEM_INCOME_CATEGORIES)[number];
