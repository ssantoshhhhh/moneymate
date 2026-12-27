import { findAmounts, type FoundAmount } from '../../shared/utils/amounts.js';
import { findDateInText, parsePeriod } from '../../shared/utils/date-phrases.js';
import { addMonths, endOfMonth, MONTH_NAMES, parts, ymd, type Ymd } from '../../shared/utils/dates.js';
import { toAmountString } from '../../shared/utils/money.js';
import { CATEGORY_SYNONYMS, guessCategory } from '../categories/category-keywords.js';
import { emptyInterpretation, type AiInterpretation, type AiTransaction } from './ai.contract.js';
import type { InterpretInput } from './ai.provider.js';

/**
 * Deterministic, rule-based interpreter with the same output contract as the
 * LLM. Used as the AI provider in development/tests (AI_PROVIDER=mock) and as
 * a degraded-mode fallback when the LLM is unavailable. It favours asking over
 * guessing: anything it is unsure about is flagged for confirmation.
 */

const QUESTION_START =
  /^(how|what|what's|whats|which|show|list|give|tell|compare|when|where|why|did|do|can|is|am|get|display|view|kitna|kitne|kitni|kya|kaha|kahan)\b/;
const PERSON =
  /\b(dad|mom|mother|father|papa|mummy|amma|appa|friend|brother|sister|bro|sis|uncle|aunt|aunty|wife|husband|cousin|roommate|colleague)\b/;
const MERCHANTS = [
  'zomato',
  'swiggy',
  'amazon',
  'flipkart',
  'uber',
  'ola',
  'rapido',
  'dmart',
  'bigbasket',
  'blinkit',
  'zepto',
  'starbucks',
  'myntra',
  'netflix',
  'spotify',
  'irctc',
  'dominos',
  'mcdonalds',
  'kfc',
];

const FILLER = new Set([
  'i',
  'im',
  "i'm",
  'me',
  'my',
  'mine',
  'spent',
  'spend',
  'spending',
  'paid',
  'pay',
  'paying',
  'on',
  'for',
  'rupees',
  'rupee',
  'rs',
  'inr',
  'the',
  'a',
  'an',
  'received',
  'receive',
  'got',
  'get',
  'as',
  'from',
  'had',
  'have',
  'bought',
  'buy',
  'purchased',
  'to',
  'of',
  'worth',
  'and',
  'at',
  'in',
  'just',
  'some',
  'today',
  'yesterday',
  'was',
  'is',
  'it',
  'were',
  'did',
  'credited',
  'debited',
  'earned',
  'via',
  'using',
  'with',
  'by',
  'cash',
  'upi',
  'gpay',
  'phonepe',
  'paytm',
  'card',
  'this',
  'that',
  'morning',
  'evening',
  'night',
  'tonight',
  'k',
  'thousand',
  'lakh',
  'lakhs',
  'crore',
  'expense',
  'income',
  'also',
  'then',
  'transferred',
  'transfer',
  'moved',
  'sent',
  'account',
  'into',
  'gave',
  'like',
  'around',
  'about',
  'total',
  'bill',
]);

function titleCase(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

function findCategoryMention(text: string, names: string[]): string | null {
  const t = ` ${text.toLowerCase()} `;
  const sorted = [...names].sort((a, b) => b.length - a.length);
  for (const n of sorted) {
    if (new RegExp(`[^a-z]${n.toLowerCase().replace(/ /g, '\\s+')}[^a-z]`).test(t)) return n;
  }
  for (const [syn, canonical] of Object.entries(CATEGORY_SYNONYMS)) {
    if (names.includes(canonical) && new RegExp(`[^a-z]${syn}[^a-z]`).test(t)) return canonical;
  }
  return null;
}

function paymentMethod(t: string): AiTransaction['payment_method'] {
  if (/\b(upi|gpay|google pay|phonepe|phone pe|paytm|bhim)\b/.test(t)) return 'UPI';
  if (/\bcredit card\b/.test(t)) return 'CREDIT_CARD';
  if (/\bdebit card\b/.test(t)) return 'DEBIT_CARD';
  if (/\bnet ?banking\b/.test(t)) return 'NET_BANKING';
  if (/\bin cash\b|\bcash\b/.test(t)) return 'CASH';
  return null;
}

function merchant(text: string): string | null {
  const t = text.toLowerCase();
  const known = MERCHANTS.find((m) => new RegExp(`\\b${m}\\b`).test(t));
  if (known) return titleCase(known);
  const at = /\bat\s+([A-Z][\w&'-]*(?:\s+[A-Z][\w&'-]*){0,2})/.exec(text);
  return at ? at[1]!.trim() : null;
}

function describe(segment: string, amounts: FoundAmount[], dateText: string | null): string | null {
  let s = segment;
  for (const a of amounts) s = s.replace(a.text, ' ');
  if (dateText) s = s.replace(new RegExp(dateText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' ');
  s = s
    .replace(/[₹]|\/-|[!?.,;:]/g, ' ')
    .replace(/(^|\s)[-–—=]+(?=\s|$)/g, ' ')
    .replace(/\b\d+\b/g, ' ');
  const words = s
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w && !FILLER.has(w));
  if (words.length === 0) return null;
  return titleCase(words.slice(0, 6).join(' ')).slice(0, 80);
}

type TxType = 'INCOME' | 'EXPENSE' | 'REFUND' | 'TRANSFER';

function detectType(t: string): TxType | null {
  if (
    /\b(transfer(?:red)?|moved?|deposit(?:ed)?)\b[^.]*\b(to|into)\b[^.]*\b(savings|account|bank|wallet|fd|rd)\b/.test(
      t,
    )
  )
    return 'TRANSFER';
  if (/\bwithdr[ae]w\b|\bwithdrawal\b|\batm\b/.test(t)) return 'TRANSFER';
  if (/\brefund(?:ed)?\b|\breturned\b[^.]*\b(order|item|product|purchase)\b|\bmoney back\b/.test(t))
    return 'REFUND';
  if (/\b(client|customer|employer|company|boss)\b[^.]*\b(paid|sent|transferred)\b/.test(t)) return 'INCOME';
  const income =
    /\b(received|receive|got|earned|earn|credited|salary|stipend|paid me|gave me|returned|won|bonus|cashback|sold|income|mila|mile|mili|aaya|aaye)\b/;
  if (income.test(t)) return 'INCOME';
  const expense =
    /\b(spent|spend|paid|pay|bought|buy|purchased|gave|give|cost|costs|debited|expense|had|ordered|lent|lend|diye|diya|di|liya|liye|li|kharida|kharidi|bhara|bhari|dalwaya|dalwaye|kharcha|kharch)\b/;
  if (expense.test(t)) return 'EXPENSE';
  return null;
}

/** Splits "100 on snacks and 60 on tea" into one segment per amount. */
function segmentsByAmount(text: string): { segment: string; amounts: FoundAmount[] }[] {
  // Commas between digits are thousands separators ("₹1,00,000"), not list separators.
  const pieces = text
    .split(/\s*(?:(?<!\d),|,(?!\d)|;|&|\band\b|\bplus\b|\balso\b|\baur\b)\s*/i)
    .filter(Boolean);
  const out: { segment: string; amounts: FoundAmount[] }[] = [];
  let carry = '';
  for (const piece of pieces) {
    const amounts = findAmounts(piece);
    if (amounts.length === 0) {
      // "biryani and coke for 300" -> description words join the next amount
      if (out.length > 0 && !carry) out[out.length - 1]!.segment += ` ${piece}`;
      else carry = `${carry} ${piece}`.trim();
      continue;
    }
    if (amounts.length === 1) {
      out.push({ segment: `${carry} ${piece}`.trim(), amounts });
    } else {
      // "100 on snacks 60 on tea": cut at each amount
      for (let i = 0; i < amounts.length; i++) {
        const start =
          i === 0
            ? 0
            : piece.indexOf(
                amounts[i]!.text,
                piece.indexOf(amounts[i - 1]!.text) + amounts[i - 1]!.text.length,
              );
        const nextIdx =
          i + 1 < amounts.length
            ? piece.indexOf(amounts[i + 1]!.text, start + amounts[i]!.text.length)
            : piece.length;
        out.push({
          segment: `${i === 0 ? carry : ''} ${piece.slice(start, nextIdx)}`.trim(),
          amounts: [amounts[i]!],
        });
      }
    }
    carry = '';
  }
  return out;
}

function goalName(t: string): string | null {
  const m =
    /\b(?:for|towards|to)\s+(?:a\s+|an\s+|my\s+|the\s+)?([a-z][a-z ]{1,40}?)(?:\s+goal)?(?=\s+(?:by|in|within|before)\b|[.!?]|$)/.exec(
      t,
    ) ?? /\b([a-z]+(?:\s+[a-z]+)?)\s+goal\b/.exec(t);
  if (!m) return null;
  const name = m[1]!.replace(/\b(my|the|goal|fund)\b$/g, '').trim();
  return name && !/^\d/.test(name) ? titleCase(name === 'emergency' ? 'emergency fund' : name) : null;
}

function targetDate(t: string, today: Ymd): { text: string; date: Ymd } | null {
  const NUM: Record<string, number> = {
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    twelve: 12,
  };
  let m =
    /\b(?:in|within)\s+(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(months?|years?)\b/.exec(
      t,
    );
  if (m) {
    const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : NUM[m[1]!]!;
    return { text: m[0], date: addMonths(today, m[2]!.startsWith('year') ? n * 12 : n) };
  }
  m = new RegExp(
    `\\bby\\s+(?:the\\s+end\\s+of\\s+)?(${MONTH_NAMES.map((x) => x.toLowerCase()).join('|')})(?:\\s+(\\d{4}))?\\b`,
  ).exec(t);
  if (m) {
    const month = MONTH_NAMES.findIndex((x) => x.toLowerCase() === m![1]) + 1;
    let y = m[2] ? Number(m[2]) : parts(today).y;
    if (!m[2] && ymd(y, month, 1) < today.slice(0, 8) + '01') y += 1;
    return { text: m[0], date: endOfMonth(ymd(y, month, 1)) };
  }
  const d = findDateInText(t.replace(/^.*?\bby\b/, ''), today);
  if (/\bby\b/.test(t) && d) return { text: d.text, date: d.date };
  return null;
}

export function interpretRuleBased(input: InterpretInput): AiInterpretation {
  // A pending clarification is answered by re-reading the original request
  // together with the answer ("spent on petrol" + "500").
  const original =
    input.pending && typeof input.pending.draft === 'object' && input.pending.draft !== null
      ? String((input.pending.draft as { text?: unknown }).text ?? '')
      : '';
  const text = (original ? `${original} ${input.text}` : input.text).trim();
  const t = text.toLowerCase().replace(/\s+/g, ' ').trim();
  const r = emptyInterpretation();
  const allCategories = [...input.categories.expense, ...input.categories.income];
  const amounts = findAmounts(text);
  const isQuestion = QUESTION_START.test(t) || t.endsWith('?');

  if (/^(help|menu|commands|what can you do|how does this work|\/help)\b/.test(t))
    return { ...r, intent: 'HELP' };

  // ---- End-of-day lists: one transaction per line ----------------------------
  const list = interpretList(input, input.text);
  if (list) return list;

  // ---- Insights -----------------------------------------------------------
  if (
    /\b(where am i spending|why (are|is) my (expenses|spending)|suggestions?|tips|advice|how (can|do|should) i (save|reduce|cut|control)|unusual|analy[sz]e|spending (habits|pattern)|financial behaviou?r|consumes? most|how much can i save|compare the last (three|two|\d+) months|changed)\b/.test(
      t,
    )
  ) {
    return { ...r, intent: 'GET_FINANCIAL_INSIGHTS', period: { ...r.period, text } };
  }

  // ---- Reports --------------------------------------------------------------
  if (/\b(report|statement|excel|xlsx|pdf|spreadsheet|workbook|financial records)\b/.test(t)) {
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
  }

  // ---- Budgets ---------------------------------------------------------------
  if (/\bbudget\b/.test(t)) {
    if (
      amounts.length === 1 &&
      /\b(set|create|make|change|update|increase|reduce|decrease|is|to|of|=)\b/.test(t)
    ) {
      const category = findCategoryMention(t, input.categories.expense);
      const isOverall =
        !category || (/\b(overall|total|monthly budget to|my budget to)\b/.test(t) && !category);
      return {
        ...r,
        intent: 'SET_BUDGET',
        budget: {
          category: isOverall ? null : category,
          amount_text: amounts[0]!.text,
          amount: toAmountString(amounts[0]!.value),
        },
      };
    }
    return {
      ...r,
      intent: 'GET_BUDGET',
      filters: { ...r.filters, category: findCategoryMention(t, input.categories.expense) },
    };
  }

  // ---- Savings goals -------------------------------------------------------------
  const contributionMatch =
    /\b(add(?:ed)?|put|deposit(?:ed)?|saved|save|move|moved|contribute(?:d)?)\b.*\b(to|towards|into|for|in)\b.*\bgoal\b/.test(
      t,
    ) ||
    /\b(add(?:ed)?|put|deposit(?:ed)?|contribute(?:d)?)\s+[₹\w,. ]+\s+(to|towards|into)\s+(my\s+)?[a-z ]+(fund|goal|savings)\b/.test(
      t,
    );
  if (contributionMatch && amounts.length >= 1 && !/\b(new|create|set)\b/.test(t)) {
    return {
      ...r,
      intent: 'ADD_GOAL_CONTRIBUTION',
      goal: {
        ...r.goal,
        name: goalName(t),
        contribution_amount_text: amounts[0]!.text,
        contribution_amount: toAmountString(amounts[0]!.value),
      },
    };
  }
  if (/\bgoals?\b/.test(t) && amounts.length === 0) return { ...r, intent: 'GET_GOALS' };
  if (
    /\b(save|saving|goal)\b/.test(t) &&
    amounts.length >= 1 &&
    !isQuestion &&
    !/\b(saved|did i save)\b/.test(t)
  ) {
    const td = targetDate(t, input.today);
    return {
      ...r,
      intent: 'CREATE_SAVINGS_GOAL',
      goal: {
        ...r.goal,
        name: goalName(t),
        target_amount_text: amounts[0]!.text,
        target_amount: toAmountString(amounts[0]!.value),
        target_date_text: td?.text ?? null,
        target_date: td?.date ?? null,
      },
    };
  }

  // ---- Recurring ---------------------------------------------------------------
  const recurringFreq = /\b(every\s*day|daily|each day)\b/.test(t)
    ? 'DAILY'
    : /\b(every\s+week|weekly|each week|every\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/.test(
          t,
        )
      ? 'WEEKLY'
      : /\b(every\s+month|monthly|each month|per month|a month|every \d{1,2}(st|nd|rd|th))\b/.test(t)
        ? 'MONTHLY'
        : null;
  if (
    /\b(recurring|upcoming payments?|scheduled payments?|my subscriptions)\b/.test(t) &&
    amounts.length === 0
  ) {
    return { ...r, intent: 'GET_RECURRING_TRANSACTIONS' };
  }
  if (recurringFreq && amounts.length >= 1 && !isQuestion) {
    const isIncome = /\b(salary|stipend|income|receive|get|earn|credited)\b/.test(t);
    const kind = isIncome ? 'INCOME' : 'EXPENSE';
    const dom = /\b(?:on\s+(?:the\s+)?)?(\d{1,2})(?:st|nd|rd|th)\b/.exec(t);
    const dowMatch = /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(t);
    const desc = describe(
      text.replace(
        /\b(every|each|per)\s+\w+|\bmonthly\b|\bweekly\b|\bdaily\b|\brecurring\b|\bon\s+(the\s+)?\d{1,2}(st|nd|rd|th)\b/gi,
        ' ',
      ),
      amounts,
      null,
    );
    const category =
      findCategoryMention(t, kind === 'EXPENSE' ? input.categories.expense : input.categories.income) ??
      guessCategory(t, kind);
    return {
      ...r,
      intent: 'CREATE_RECURRING',
      recurring: {
        description: desc ?? category,
        type: kind,
        amount_text: amounts[0]!.text,
        amount: toAmountString(amounts[0]!.value),
        category,
        frequency: recurringFreq,
        day_of_month: recurringFreq === 'MONTHLY' && dom ? Number(dom[1]) : null,
        day_of_week:
          recurringFreq === 'WEEKLY' && dowMatch
            ? ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'].indexOf(
                dowMatch[1]!,
              )
            : null,
        start_date: null,
      },
      requires_confirmation: true,
      confidence: 0.75,
    };
  }

  // ---- Delete / undo ---------------------------------------------------------------
  if (/^(undo|delete|remove|cancel|erase)\b/.test(t) && !/\baccount\b/.test(t)) {
    const match =
      /\b(?:delete|remove|erase|cancel)\s+(?:the\s+|my\s+)?(?!(?:my|the|last|that|previous|recent|this)\b)([a-z]+(?:\s+[a-z]+)?)\s+(?:expense|transaction|entry|income|payment)\b/.exec(
        t,
      );
    return {
      ...r,
      intent: 'DELETE_TRANSACTION',
      update: { ...r.update, target: match ? 'MATCH' : 'LAST', match_text: match ? match[1]! : null },
      requires_confirmation: !/^undo\b/.test(t),
    };
  }

  // ---- Update / correct ---------------------------------------------------------------
  if (
    /\b(change|update|correct|edit|fix|make)\b.*\b(category|date|amount|description|it|that)\b/.test(t) ||
    /\bactually\b.*\b(was|is)\b|\bthat was\b.*\d|\bnot\s+[₹\d]/.test(t)
  ) {
    const newCategory = /\bcategory\b|\bto\b/.test(t)
      ? findCategoryMention(t.replace(/^.*\bto\b/, ''), allCategories)
      : null;
    const dateMatch = /\bdate\b/.test(t) ? findDateInText(t.replace(/^.*\bdate\b/, ''), input.today) : null;
    const amountCandidates = /\bamount\b|\bwas\b|\bis\b|\bnot\b/.test(t) ? amounts : [];
    // "it was 250 not 200" -> the first amount is the corrected one
    const newAmount = amountCandidates[0] ?? null;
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
  }

  // ---- Balance & queries ---------------------------------------------------------------
  if (/\bbalance\b/.test(t)) return { ...r, intent: 'GET_BALANCE' };

  if (
    isQuestion ||
    (amounts.length === 0 && /\b(summary|history|transactions|expenses|income|spending)\b/.test(t))
  ) {
    const period = parsePeriod(t, input.today);
    const category = findCategoryMention(t, allCategories);
    const type = /\b(spend|spent|spending|expenses?|expenditure|cost|kharcha|kharch|kharche)\b/.test(t)
      ? 'EXPENSE'
      : /\b(earn|earned|income|received|receive|make|made)\b/.test(t)
        ? 'INCOME'
        : 'ALL';
    const limitMatch = /\b(?:last|recent|latest|top)\s+(\d{1,2})\b/.exec(t);
    const base = { ...r, period: { text: period.ok ? text : null, start_date: null, end_date: null } };

    if (/\bcompare\b|\bvs\.?\b|\bversus\b/.test(t))
      return {
        ...base,
        intent: 'GET_SUMMARY',
        filters: { ...r.filters, query_kind: 'COMPARE', type, category },
      };
    if (/\b(biggest|largest|highest|most expensive|top)\s+(expense|spend|purchase|transaction)\b/.test(t)) {
      return {
        ...base,
        intent: 'GET_TRANSACTIONS',
        filters: { ...r.filters, query_kind: 'TOP_EXPENSE', type: 'EXPENSE', category, limit: 1 },
      };
    }
    if (/\bcategor(y|ies)\b/.test(t) && /\b(most|highest|top|biggest|max)\b/.test(t)) {
      return {
        ...base,
        intent: 'GET_SUMMARY',
        filters: { ...r.filters, query_kind: 'TOP_CATEGORY', type: 'EXPENSE' },
      };
    }
    if (/\b(save|saved|savings)\b/.test(t))
      return {
        ...base,
        intent: 'GET_SUMMARY',
        filters: { ...r.filters, query_kind: 'SAVINGS', type: 'ALL' },
      };
    if (/\b(show|list|history|recent|latest|transactions|entries)\b/.test(t) && !/\bhow much\b/.test(t)) {
      return {
        ...base,
        intent: 'GET_TRANSACTIONS',
        filters: {
          type: type === 'ALL' ? null : type,
          category,
          limit: limitMatch ? Math.min(Number(limitMatch[1]), 50) : 10,
          query_kind: 'LIST',
        },
      };
    }
    if (
      /\b(how much|total|summary|spent|spend|earn|earned|income|expenses|kitna|kitne|kharcha|kharch)\b/.test(
        t,
      )
    ) {
      return {
        ...base,
        intent: 'GET_SUMMARY',
        filters: { ...r.filters, query_kind: 'TOTALS', type, category },
      };
    }
  }

  return transactionsFrom(input, text, r);
}

/**
 * Transaction extraction for one message (or one line of a list).
 * `r` is the empty interpretation to fill.
 */
function transactionsFrom(input: InterpretInput, text: string, r: AiInterpretation): AiInterpretation {
  const t = text.toLowerCase().replace(/\s+/g, ' ').trim();
  const amounts = findAmounts(text);
  const dateMatch = findDateInText(t, input.today);
  const date = dateMatch?.date ?? input.today;
  const globalType = detectType(t);
  const person =
    PERSON.test(t) || /\b(?:paid|gave|sent|lent|to)\s+[A-Z][a-z]{2,}\b/.test(text.replace(/^[A-Z]/, ''));
  const pm = paymentMethod(t);

  if (amounts.length === 0) {
    if (globalType && globalType !== 'TRANSFER') {
      const desc = describe(text, [], dateMatch?.text ?? null);
      const verb = globalType === 'INCOME' ? 'receive' : 'spend';
      return {
        ...r,
        intent: 'CREATE_TRANSACTION',
        transactions: [
          {
            amount_text: null,
            amount: null,
            currency: null,
            type: globalType,
            category: guessCategory(t, globalType === 'INCOME' ? 'INCOME' : 'EXPENSE'),
            description: desc,
            merchant: merchant(text),
            payment_method: pm,
            date_text: dateMatch?.text ?? null,
            date,
            from_account: null,
            to_account: null,
            counterparty_is_person: person,
          },
        ],
        missing_fields: ['amount'],
        clarification_question: `How much did you ${verb}${desc ? ` on ${desc.toLowerCase()}` : ''}?`,
        confidence: 0.8,
      };
    }
    return { ...r, intent: 'UNKNOWN', confidence: 0.3 };
  }

  const transactions: AiTransaction[] = [];
  let requiresConfirmation = false;
  let lowConfidence = false;
  const missing = new Set<string>();

  for (const { segment, amounts: segAmounts } of segmentsByAmount(text)) {
    const st = segment.toLowerCase();
    let type = detectType(st) ?? globalType;
    if (!type) {
      // No verb: infer only from an unambiguous expense keyword ("180 biryani").
      if (guessCategory(st, 'EXPENSE')) type = 'EXPENSE';
      else if (guessCategory(st, 'INCOME')) type = 'INCOME';
    }
    if (!type) missing.add('type');
    const kind = type === 'INCOME' ? 'INCOME' : 'EXPENSE';
    const category =
      type === 'TRANSFER'
        ? null
        : (findCategoryMention(st, kind === 'INCOME' ? input.categories.income : input.categories.expense) ??
          guessCategory(st, kind) ??
          guessCategory(t, kind));
    if (type && type !== 'TRANSFER' && !category) lowConfidence = true;
    const segPerson = PERSON.test(st) || person;
    if (segPerson && (type === 'INCOME' || type === 'EXPENSE') && !guessCategory(st, kind))
      requiresConfirmation = true;

    const toAccount =
      type === 'TRANSFER'
        ? (/\b(?:to|into)\s+(?:my\s+)?([a-z]+(?:\s+[a-z]+)?)\s*(?:account|a\/c|wallet)?\b/.exec(st)?.[1] ??
          null)
        : null;
    const fromAccount =
      type === 'TRANSFER'
        ? (/\bfrom\s+(?:my\s+)?([a-z]+(?:\s+[a-z]+)?)\s*(?:account|a\/c|wallet)?\b/.exec(st)?.[1] ?? null)
        : null;

    transactions.push({
      amount_text: segAmounts[0]!.text,
      amount: toAmountString(segAmounts[0]!.value),
      currency: /\$|\busd\b|dollars?/.test(st) ? 'USD' : null,
      type,
      category,
      description: describe(segment, segAmounts, dateMatch?.text ?? null) ?? category,
      merchant: merchant(segment),
      payment_method: paymentMethod(st) ?? pm,
      date_text: dateMatch?.text ?? null,
      date,
      from_account: fromAccount,
      to_account: toAccount?.replace(/\s+(account|a\/c)$/, '') ?? null,
      counterparty_is_person: segPerson,
    });
  }

  const clarification = missing.has('type')
    ? `Was ${transactions.map((x) => `₹${x.amount_text?.replace(/^₹\s*/, '')}`).join(' and ')} money you spent or money you received?`
    : null;

  return {
    ...r,
    intent: 'CREATE_TRANSACTION',
    transactions,
    missing_fields: [...missing],
    clarification_question: clarification,
    requires_confirmation: requiresConfirmation || input.source === 'VOICE',
    confidence: lowConfidence ? 0.6 : 0.9,
  };
}

// ---------------------------------------------------------------------------
// Multi-line lists ("groceries 200\nlunch 150\nauto 60")
// ---------------------------------------------------------------------------

const LIST_PREFIX = /^\s*(?:[-*•·▪>]+|\(?\d{1,2}[.)](?=\s))\s*/;
const QUANTITY_PREFIX = /^(\d{1,2})\s*(?:x\s*)?(?=[a-z])/i;
export const MAX_LIST_ITEMS = 50;

/**
 * A message with several lines is read line by line: every line with an
 * amount is one transaction; lines without an amount are headers whose date
 * ("Yesterday:") and type ("Income:", "Spent today:") apply to the lines below.
 * A bare "item amount" line in a list is an expense unless it is clearly
 * income (salary, received, ...). Returns null when the text is not a list.
 */
function interpretList(input: InterpretInput, raw: string): AiInterpretation | null {
  if (input.pending) return null;
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.replace(LIST_PREFIX, '').trim())
    .filter(Boolean);
  const amountLines = lines.filter((l) => findAmounts(l).length > 0);
  if (lines.length < 2 || amountLines.length === 0) return null;

  const out = emptyInterpretation('CREATE_TRANSACTION');
  if (amountLines.length > MAX_LIST_ITEMS) {
    return {
      ...out,
      missing_fields: ['split'],
      clarification_question: `That's ${amountLines.length} items. Please send at most ${MAX_LIST_ITEMS} per message.`,
    };
  }

  let headerDate: { text: string; date: string } | null = null;
  let headerType: TxType | null = null;
  let confirm = false;
  let lowConfidence = false;
  for (const original of lines) {
    let line = original;
    if (findAmounts(line).length === 0) {
      // Header line
      headerDate = findDateInText(line.toLowerCase(), input.today) ?? headerDate;
      headerType =
        detectType(line.toLowerCase()) ??
        (/\b(income|earnings|received)\b/i.test(line) ? 'INCOME' : headerType);
      continue;
    }
    // "2 samosa 30": a leading small number before an item word is a quantity.
    if (findAmounts(line).length > 1) line = line.replace(QUANTITY_PREFIX, '');
    const one = transactionsFrom({ ...input, text: line, pending: null }, line, emptyInterpretation());
    for (const tx of one.transactions) {
      if (!tx.type) {
        const income = headerType === 'INCOME' || guessCategory(line, 'INCOME') !== null;
        tx.type = headerType ?? (income ? 'INCOME' : 'EXPENSE');
        if (tx.type === 'INCOME' && !tx.category) tx.category = guessCategory(line, 'INCOME');
        if (tx.type === 'EXPENSE' && !tx.category) tx.category = guessCategory(line, 'EXPENSE');
      }
      if (!tx.date_text && headerDate) {
        tx.date_text = headerDate.text;
        tx.date = headerDate.date;
      }
      out.transactions.push(tx);
    }
    confirm ||= one.requires_confirmation;
    lowConfidence ||= one.confidence < 0.7;
  }
  return {
    ...out,
    requires_confirmation: confirm || input.source === 'VOICE',
    confidence: lowConfidence ? 0.6 : 0.9,
  };
}
