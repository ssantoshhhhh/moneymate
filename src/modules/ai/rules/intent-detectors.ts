import { type FoundAmount } from '../../../shared/utils/amounts.js';
import { findDateInText, parsePeriod } from '../../../shared/utils/date-phrases.js';
import { toAmountString } from '../../../shared/utils/money.js';
import { guessCategory } from '../../categories/category-keywords.js';
import type { AiInterpretation } from '../ai.contract.js';
import type { InterpretInput } from '../ai.provider.js';
import { goalName, targetDate } from './goal-phrases.js';
import { describe, findCategoryMention } from './text-features.js';
import { interpretList } from './transactions.js';

/** A message prepared once and shared by every detector. */
export interface Message {
  input: InterpretInput;
  /** Original text (with any pending clarification prepended). */
  text: string;
  /** Lower-cased, whitespace-collapsed text used for matching. */
  t: string;
  amounts: FoundAmount[];
  isQuestion: boolean;
  /** Empty interpretation the detectors fill in. */
  r: AiInterpretation;
}

/** Returns a full interpretation when the message is this intent, else null (try the next one). */
export type IntentDetector = (m: Message) => AiInterpretation | null;

const amountFields = (a: FoundAmount) => ({ text: a.text, value: toAmountString(a.value) });

const help: IntentDetector = ({ t, r }) =>
  /^(help|menu|commands|what can you do|how does this work|\/help)\b/.test(t)
    ? { ...r, intent: 'HELP' }
    : null;

const endOfDayList: IntentDetector = ({ input }) => interpretList(input, input.text);

const INSIGHT =
  /\b(where am i spending|why (are|is) my (expenses|spending)|suggestions?|tips|advice|how (can|do|should) i (save|reduce|cut|control)|unusual|analy[sz]e|spending (habits|pattern)|financial behaviou?r|consumes? most|how much can i save|compare the last (three|two|\d+) months|changed)\b/;
const insights: IntentDetector = ({ t, text, r }) =>
  INSIGHT.test(t) ? { ...r, intent: 'GET_FINANCIAL_INSIGHTS', period: { ...r.period, text } } : null;

const report: IntentDetector = ({ t, text, r, input }) => {
  if (!/\b(report|statement|excel|xlsx|pdf|spreadsheet|workbook|financial records)\b/.test(t)) return null;
  const category = findCategoryMention(t, input.categories.expense);
  const incomeOnly = /\bincome\b/.test(t) && !/\bexpenses?\b/.test(t);
  const expenseOnly = /\bexpenses?\b/.test(t) && !/\bincome\b/.test(t) && !category;
  return {
    ...r,
    intent: 'GET_REPORT',
    period: { ...r.period, text },
    report: {
      format: /\bpdf\b|\bstatement\b/.test(t) && !/\bexcel\b/.test(t) ? 'PDF' : 'XLSX',
      scope: category ? 'CATEGORY' : incomeOnly ? 'INCOME_ONLY' : expenseOnly ? 'EXPENSE_ONLY' : 'FULL',
    },
    filters: { ...r.filters, category },
  };
};

const budget: IntentDetector = ({ t, r, amounts, input }) => {
  if (!/\bbudget\b/.test(t)) return null;
  const category = findCategoryMention(t, input.categories.expense);
  const isSet =
    amounts.length === 1 &&
    /\b(set|create|make|change|update|increase|reduce|decrease|is|to|of|for|=)\b/.test(t);
  if (!isSet) return { ...r, intent: 'GET_BUDGET', filters: { ...r.filters, category } };
  const a = amountFields(amounts[0]!);
  return {
    ...r,
    intent: 'SET_BUDGET',
    budget: { category: category ?? null, amount_text: a.text, amount: a.value },
  };
};

const CONTRIBUTION = [
  /\b(add(?:ed)?|put|deposit(?:ed)?|saved|save|move|moved|contribute(?:d)?)\b.*\b(to|towards|into|for|in)\b.*\bgoal\b/,
  /\b(add(?:ed)?|put|deposit(?:ed)?|contribute(?:d)?)\s+[₹\w,. ]+\s+(to|towards|into)\s+(my\s+)?[a-z ]+(fund|goal|savings)\b/,
];
const goalContribution: IntentDetector = ({ t, r, amounts }) => {
  if (!CONTRIBUTION.some((rx) => rx.test(t)) || amounts.length === 0 || /\b(new|create|set)\b/.test(t))
    return null;
  const a = amountFields(amounts[0]!);
  return {
    ...r,
    intent: 'ADD_GOAL_CONTRIBUTION',
    goal: { ...r.goal, name: goalName(t), contribution_amount_text: a.text, contribution_amount: a.value },
  };
};

const listGoals: IntentDetector = ({ t, r, amounts }) =>
  /\bgoals?\b/.test(t) && amounts.length === 0 ? { ...r, intent: 'GET_GOALS' } : null;

const createGoal: IntentDetector = ({ t, r, amounts, isQuestion, input }) => {
  if (
    !/\b(save|saving|goal)\b/.test(t) ||
    amounts.length === 0 ||
    isQuestion ||
    /\b(saved|did i save)\b/.test(t)
  )
    return null;
  const a = amountFields(amounts[0]!);
  const td = targetDate(t, input.today);
  return {
    ...r,
    intent: 'CREATE_SAVINGS_GOAL',
    goal: {
      ...r.goal,
      name: goalName(t),
      target_amount_text: a.text,
      target_amount: a.value,
      target_date_text: td?.text ?? null,
      target_date: td?.date ?? null,
    },
  };
};

const listRecurring: IntentDetector = ({ t, r, amounts }) =>
  /\b(recurring|upcoming payments?|scheduled payments?|my subscriptions)\b/.test(t) && amounts.length === 0
    ? { ...r, intent: 'GET_RECURRING_TRANSACTIONS' }
    : null;

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function frequency(t: string): 'DAILY' | 'WEEKLY' | 'MONTHLY' | null {
  if (/\b(every\s*day|daily|each day)\b/.test(t)) return 'DAILY';
  if (
    /\b(every\s+week|weekly|each week|every\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/.test(
      t,
    )
  )
    return 'WEEKLY';
  if (/\b(every\s+month|monthly|each month|per month|a month|every \d{1,2}(st|nd|rd|th))\b/.test(t))
    return 'MONTHLY';
  return null;
}

const createRecurring: IntentDetector = ({ t, text, r, amounts, isQuestion, input }) => {
  const freq = frequency(t);
  if (!freq || amounts.length === 0 || isQuestion) return null;
  const kind = /\b(salary|stipend|income|receive|get|earn|credited)\b/.test(t) ? 'INCOME' : 'EXPENSE';
  const dom = /\b(?:on\s+(?:the\s+)?)?(\d{1,2})(?:st|nd|rd|th)\b/.exec(t);
  const dow = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(t);
  const withoutSchedule = text.replace(
    /\b(every|each|per)\s+\w+|\bmonthly\b|\bweekly\b|\bdaily\b|\brecurring\b|\bon\s+(the\s+)?\d{1,2}(st|nd|rd|th)\b/gi,
    ' ',
  );
  const category =
    findCategoryMention(t, kind === 'EXPENSE' ? input.categories.expense : input.categories.income) ??
    guessCategory(t, kind);
  const a = amountFields(amounts[0]!);
  return {
    ...r,
    intent: 'CREATE_RECURRING',
    recurring: {
      description: describe(withoutSchedule, amounts, null) ?? category,
      type: kind,
      amount_text: a.text,
      amount: a.value,
      category,
      frequency: freq,
      day_of_month: freq === 'MONTHLY' && dom ? Number(dom[1]) : null,
      day_of_week: freq === 'WEEKLY' && dow ? WEEKDAYS.indexOf(dow[1]!) : null,
      start_date: null,
    },
    requires_confirmation: true,
    confidence: 0.75,
  };
};

const DELETE_MATCH =
  /\b(?:delete|remove|erase|cancel)\s+(?:the\s+|my\s+)?(?!(?:my|the|last|that|previous|recent|this)\b)([a-z]+(?:\s+[a-z]+)?)\s+(?:expense|transaction|entry|income|payment)\b/;
const deleteTransaction: IntentDetector = ({ t, r }) => {
  if (!/^(undo|delete|remove|cancel|erase)\b/.test(t) || /\baccount\b/.test(t)) return null;
  const match = DELETE_MATCH.exec(t);
  return {
    ...r,
    intent: 'DELETE_TRANSACTION',
    update: { ...r.update, target: match ? 'MATCH' : 'LAST', match_text: match ? match[1]! : null },
    requires_confirmation: !/^undo\b/.test(t),
  };
};

const updateTransaction: IntentDetector = ({ t, r, amounts, input }) => {
  const isUpdate =
    /\b(change|update|correct|edit|fix|make)\b.*\b(category|date|amount|description|it|that)\b/.test(t) ||
    /\bactually\b.*\b(was|is)\b|\bthat was\b.*\d|\bnot\s+[₹\d]/.test(t);
  if (!isUpdate) return null;
  const allCategories = [...input.categories.expense, ...input.categories.income];
  const newCategory = /\bcategory\b|\bto\b/.test(t)
    ? findCategoryMention(t.replace(/^.*\bto\b/, ''), allCategories)
    : null;
  const dateMatch = /\bdate\b/.test(t) ? findDateInText(t.replace(/^.*\bdate\b/, ''), input.today) : null;
  // "it was 250 not 200" -> the first amount is the corrected one
  const newAmount = /\bamount\b|\bwas\b|\bis\b|\bnot\b/.test(t) ? (amounts[0] ?? null) : null;
  const target = /\b(?:of|for)\s+(?:the\s+|my\s+)?([a-z]+)\s+(?:expense|transaction|entry)\b/.exec(t);
  return {
    ...r,
    intent: 'UPDATE_TRANSACTION',
    update: {
      target: target ? 'MATCH' : 'LAST',
      match_text: target ? target[1]! : null,
      new_amount_text: newAmount?.text ?? null,
      new_amount: newAmount ? toAmountString(newAmount.value) : null,
      new_category: newCategory,
      new_date_text: dateMatch?.text ?? null,
      new_date: dateMatch?.date ?? null,
      new_description: null,
    },
    requires_confirmation: false,
  };
};

const balance: IntentDetector = ({ t, r }) =>
  /\bbalance\b/.test(t) ? { ...r, intent: 'GET_BALANCE' } : null;

function flowType(t: string): 'INCOME' | 'EXPENSE' | 'ALL' {
  if (/\b(spend|spent|spending|expenses?|expenditure|cost|kharcha|kharch|kharche)\b/.test(t))
    return 'EXPENSE';
  if (/\b(earn|earned|income|received|receive|make|made)\b/.test(t)) return 'INCOME';
  return 'ALL';
}

/** Questions about totals, lists, top items, comparisons and savings. */
const query: IntentDetector = ({ t, text, r, amounts, isQuestion, input }) => {
  if (
    !isQuestion &&
    !(amounts.length === 0 && /\b(summary|history|transactions|expenses|income|spending)\b/.test(t))
  )
    return null;
  const period = parsePeriod(t, input.today);
  const category = findCategoryMention(t, [...input.categories.expense, ...input.categories.income]);
  const type = flowType(t);
  const base = { ...r, period: { text: period.ok ? text : null, start_date: null, end_date: null } };
  const summary = (filters: Partial<AiInterpretation['filters']>): AiInterpretation => ({
    ...base,
    intent: 'GET_SUMMARY',
    filters: { ...r.filters, ...filters },
  });

  if (/\bcompare\b|\bvs\.?\b|\bversus\b/.test(t)) return summary({ query_kind: 'COMPARE', type, category });
  if (/\b(biggest|largest|highest|most expensive|top)\s+(expense|spend|purchase|transaction)\b/.test(t))
    return {
      ...base,
      intent: 'GET_TRANSACTIONS',
      filters: { ...r.filters, query_kind: 'TOP_EXPENSE', type: 'EXPENSE', category, limit: 1 },
    };
  if (/\bcategor(y|ies)\b/.test(t) && /\b(most|highest|top|biggest|max)\b/.test(t))
    return summary({ query_kind: 'TOP_CATEGORY', type: 'EXPENSE' });
  if (/\b(save|saved|savings)\b/.test(t)) return summary({ query_kind: 'SAVINGS', type: 'ALL' });
  if (/\b(show|list|history|recent|latest|transactions|entries)\b/.test(t) && !/\bhow much\b/.test(t)) {
    const limit = /\b(?:last|recent|latest|top)\s+(\d{1,2})\b/.exec(t);
    return {
      ...base,
      intent: 'GET_TRANSACTIONS',
      filters: {
        type: type === 'ALL' ? null : type,
        category,
        limit: limit ? Math.min(Number(limit[1]), 50) : 10,
        query_kind: 'LIST',
      },
    };
  }
  if (
    /\b(how much|total|summary|spent|spend|earn|earned|income|expenses|kitna|kitne|kharcha|kharch)\b/.test(t)
  )
    return summary({ query_kind: 'TOTALS', type, category });
  return null;
};

/** Tried in order; the first match wins. Anything left is read as transactions. */
export const INTENT_DETECTORS: readonly IntentDetector[] = [
  help,
  endOfDayList,
  insights,
  report,
  budget,
  goalContribution,
  listGoals,
  createGoal,
  listRecurring,
  createRecurring,
  deleteTransaction,
  updateTransaction,
  balance,
  query,
];
