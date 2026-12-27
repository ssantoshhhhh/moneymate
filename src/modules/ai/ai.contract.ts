import { z } from 'zod';

/**
 * The structured-output contract between the language model and the backend.
 *
 * - The JSON Schema below is sent to the model (strict mode: every key
 *   required, nullable where optional, no extra keys).
 * - The Zod schema re-validates whatever comes back. Nothing the model returns
 *   is trusted until it passes Zod *and* the business guards (guards.ts).
 * - The model never sees SQL, never computes totals, never writes data.
 */

export const INTENTS = [
  'CREATE_TRANSACTION',
  'UPDATE_TRANSACTION',
  'DELETE_TRANSACTION',
  'GET_BALANCE',
  'GET_SUMMARY',
  'GET_TRANSACTIONS',
  'GET_REPORT',
  'SET_BUDGET',
  'GET_BUDGET',
  'CREATE_SAVINGS_GOAL',
  'ADD_GOAL_CONTRIBUTION',
  'GET_GOALS',
  'CREATE_RECURRING',
  'GET_RECURRING_TRANSACTIONS',
  'GET_FINANCIAL_INSIGHTS',
  'HELP',
  'UNKNOWN',
] as const;
export type Intent = (typeof INTENTS)[number];

export const TX_TYPES = ['INCOME', 'EXPENSE', 'REFUND', 'TRANSFER'] as const;
export const PAYMENT_METHODS = [
  'CASH',
  'UPI',
  'DEBIT_CARD',
  'CREDIT_CARD',
  'NET_BANKING',
  'BANK_TRANSFER',
  'WALLET',
  'CHEQUE',
  'OTHER',
] as const;
export const QUERY_KINDS = ['TOTALS', 'LIST', 'TOP_EXPENSE', 'TOP_CATEGORY', 'COMPARE', 'SAVINGS'] as const;
export const REPORT_SCOPES = ['FULL', 'CATEGORY', 'INCOME_ONLY', 'EXPENSE_ONLY'] as const;
export const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY'] as const;

const str = z.string().max(500);
const nstr = str.nullable();
const dateStr = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable();
const amountStr = z
  .string()
  .regex(/^\d{1,13}(\.\d{1,4})?$/)
  .nullable();

export const aiTransactionSchema = z.object({
  amount_text: nstr,
  amount: amountStr,
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  type: z.enum(TX_TYPES).nullable(),
  category: nstr,
  description: nstr,
  merchant: nstr,
  payment_method: z.enum(PAYMENT_METHODS).nullable(),
  date_text: nstr,
  date: dateStr,
  from_account: nstr,
  to_account: nstr,
  counterparty_is_person: z.boolean(),
});

export const aiInterpretationSchema = z.object({
  intent: z.enum(INTENTS),
  transactions: z.array(aiTransactionSchema).max(50),
  period: z.object({ text: nstr, start_date: dateStr, end_date: dateStr }),
  filters: z.object({
    type: z.enum(['INCOME', 'EXPENSE', 'ALL']).nullable(),
    category: nstr,
    limit: z.number().int().min(1).max(50).nullable(),
    query_kind: z.enum(QUERY_KINDS).nullable(),
  }),
  report: z.object({ format: z.enum(['XLSX', 'PDF']).nullable(), scope: z.enum(REPORT_SCOPES).nullable() }),
  budget: z.object({ category: nstr, amount_text: nstr, amount: amountStr }),
  goal: z.object({
    name: nstr,
    target_amount_text: nstr,
    target_amount: amountStr,
    target_date_text: nstr,
    target_date: dateStr,
    contribution_amount_text: nstr,
    contribution_amount: amountStr,
  }),
  recurring: z.object({
    description: nstr,
    type: z.enum(['INCOME', 'EXPENSE']).nullable(),
    amount_text: nstr,
    amount: amountStr,
    category: nstr,
    frequency: z.enum(FREQUENCIES).nullable(),
    day_of_month: z.number().int().min(1).max(31).nullable(),
    day_of_week: z.number().int().min(0).max(6).nullable(),
    start_date: dateStr,
  }),
  update: z.object({
    target: z.enum(['LAST', 'MATCH']).nullable(),
    match_text: nstr,
    new_amount_text: nstr,
    new_amount: amountStr,
    new_category: nstr,
    new_date_text: nstr,
    new_date: dateStr,
    new_description: nstr,
  }),
  missing_fields: z.array(z.string().max(50)).max(10),
  clarification_question: nstr,
  requires_confirmation: z.boolean(),
  confidence: z.number().min(0).max(1),
});

export type AiInterpretation = z.infer<typeof aiInterpretationSchema>;
export type AiTransaction = z.infer<typeof aiTransactionSchema>;

/** An "empty" interpretation the rule-based interpreter fills in. */
export function emptyInterpretation(intent: Intent = 'UNKNOWN'): AiInterpretation {
  return {
    intent,
    transactions: [],
    period: { text: null, start_date: null, end_date: null },
    filters: { type: null, category: null, limit: null, query_kind: null },
    report: { format: null, scope: null },
    budget: { category: null, amount_text: null, amount: null },
    goal: {
      name: null,
      target_amount_text: null,
      target_amount: null,
      target_date_text: null,
      target_date: null,
      contribution_amount_text: null,
      contribution_amount: null,
    },
    recurring: {
      description: null,
      type: null,
      amount_text: null,
      amount: null,
      category: null,
      frequency: null,
      day_of_month: null,
      day_of_week: null,
      start_date: null,
    },
    update: {
      target: null,
      match_text: null,
      new_amount_text: null,
      new_amount: null,
      new_category: null,
      new_date_text: null,
      new_date: null,
      new_description: null,
    },
    missing_fields: [],
    clarification_question: null,
    requires_confirmation: false,
    confidence: 1,
  };
}

// ---------------------------------------------------------------------------
// JSON Schema (OpenAI structured outputs, strict mode)
// ---------------------------------------------------------------------------

type JsonSchema = Record<string, unknown>;
const S = { type: ['string', 'null'] } as const;
const B = { type: 'boolean' } as const;
const nEnum = (values: readonly string[]): JsonSchema => ({
  type: ['string', 'null'],
  enum: [...values, null],
});
const nInt = { type: ['integer', 'null'] } as const;
const obj = (properties: Record<string, JsonSchema>): JsonSchema => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

export const interpretationJsonSchema: JsonSchema = obj({
  intent: { type: 'string', enum: [...INTENTS] },
  transactions: {
    type: 'array',
    items: obj({
      amount_text: S,
      amount: S,
      currency: S,
      type: nEnum(TX_TYPES),
      category: S,
      description: S,
      merchant: S,
      payment_method: nEnum(PAYMENT_METHODS),
      date_text: S,
      date: S,
      from_account: S,
      to_account: S,
      counterparty_is_person: B,
    }),
  },
  period: obj({ text: S, start_date: S, end_date: S }),
  filters: obj({
    type: nEnum(['INCOME', 'EXPENSE', 'ALL']),
    category: S,
    limit: nInt,
    query_kind: nEnum(QUERY_KINDS),
  }),
  report: obj({ format: nEnum(['XLSX', 'PDF']), scope: nEnum(REPORT_SCOPES) }),
  budget: obj({ category: S, amount_text: S, amount: S }),
  goal: obj({
    name: S,
    target_amount_text: S,
    target_amount: S,
    target_date_text: S,
    target_date: S,
    contribution_amount_text: S,
    contribution_amount: S,
  }),
  recurring: obj({
    description: S,
    type: nEnum(['INCOME', 'EXPENSE']),
    amount_text: S,
    amount: S,
    category: S,
    frequency: nEnum(FREQUENCIES),
    day_of_month: nInt,
    day_of_week: nInt,
    start_date: S,
  }),
  update: obj({
    target: nEnum(['LAST', 'MATCH']),
    match_text: S,
    new_amount_text: S,
    new_amount: S,
    new_category: S,
    new_date_text: S,
    new_date: S,
    new_description: S,
  }),
  missing_fields: { type: 'array', items: { type: 'string' } },
  clarification_question: S,
  requires_confirmation: B,
  confidence: { type: 'number' },
});

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------

export const receiptSchema = z.object({
  is_receipt: z.boolean(),
  merchant: nstr,
  total_amount: amountStr,
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  date: dateStr,
  tax_amount: amountStr,
  payment_method: z.enum(PAYMENT_METHODS).nullable(),
  category: nstr,
  items: z.array(z.object({ name: str, amount: amountStr })).max(50),
  confidence: z.number().min(0).max(1),
  // Optional - filled by the local OCR provider only (not part of the OpenAI
  // JSON schema below, whose output omits them and so means "expense receipt").
  /** UPI screenshots can show money received; absent = EXPENSE. */
  type: z.enum(['EXPENSE', 'INCOME']).nullable().optional(),
  /** What the image was: a paper receipt or a payment-app screenshot. */
  kind: z.enum(['receipt', 'upi_screenshot']).nullable().optional(),
  /** UPI UTR / transaction id shown on a payment screenshot. */
  reference: z.string().max(64).nullable().optional(),
});
export type ReceiptExtraction = z.infer<typeof receiptSchema>;

export const receiptJsonSchema: JsonSchema = obj({
  is_receipt: B,
  merchant: S,
  total_amount: S,
  currency: S,
  date: S,
  tax_amount: S,
  payment_method: nEnum(PAYMENT_METHODS),
  category: S,
  items: { type: 'array', items: obj({ name: { type: 'string' }, amount: S }) },
  confidence: { type: 'number' },
});
