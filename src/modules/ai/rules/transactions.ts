import { findAmounts, type FoundAmount } from '../../../shared/utils/amounts.js';
import { findDateInText, type DateMatch } from '../../../shared/utils/date-phrases.js';
import type { Ymd } from '../../../shared/utils/dates.js';
import { toAmountString } from '../../../shared/utils/money.js';
import { guessCategory } from '../../categories/category-keywords.js';
import { emptyInterpretation, type AiInterpretation, type AiTransaction } from '../ai.contract.js';
import type { InterpretInput } from '../ai.provider.js';
import {
  describe,
  detectType,
  findCategoryMention,
  merchant,
  paymentMethod,
  PERSON,
  segmentsByAmount,
  type TxType,
} from './text-features.js';

/** Facts about the whole message, shared by every amount in it. */
interface MessageFacts {
  text: string;
  t: string;
  dateMatch: DateMatch | null;
  date: Ymd;
  globalType: TxType | null;
  person: boolean;
  pm: AiTransaction['payment_method'];
}

function messageFacts(input: InterpretInput, text: string): MessageFacts {
  const t = text.toLowerCase().replace(/\s+/g, ' ').trim();
  const dateMatch = findDateInText(t, input.today);
  return {
    text,
    t,
    dateMatch,
    date: dateMatch?.date ?? input.today,
    globalType: detectType(t),
    person:
      PERSON.test(t) || /\b(?:paid|gave|sent|lent|to)\s+[A-Z][a-z]{2,}\b/.test(text.replace(/^[A-Z]/, '')),
    pm: paymentMethod(t),
  };
}

/** "Spent on petrol": a transaction without an amount - ask for it, never invent one. */
function askForAmount(f: MessageFacts, r: AiInterpretation): AiInterpretation {
  if (!f.globalType || f.globalType === 'TRANSFER') return { ...r, intent: 'UNKNOWN', confidence: 0.3 };
  const desc = describe(f.text, [], f.dateMatch?.text ?? null);
  const verb = f.globalType === 'INCOME' ? 'receive' : 'spend';
  return {
    ...r,
    intent: 'CREATE_TRANSACTION',
    transactions: [
      {
        amount_text: null,
        amount: null,
        currency: null,
        type: f.globalType,
        category: guessCategory(f.t, f.globalType === 'INCOME' ? 'INCOME' : 'EXPENSE'),
        description: desc,
        merchant: merchant(f.text),
        payment_method: f.pm,
        date_text: f.dateMatch?.text ?? null,
        date: f.date,
        from_account: null,
        to_account: null,
        counterparty_is_person: f.person,
      },
    ],
    missing_fields: ['amount'],
    clarification_question: `How much did you ${verb}${desc ? ` on ${desc.toLowerCase()}` : ''}?`,
    confidence: 0.8,
  };
}

/** The segment's own verb wins; without one, only an unambiguous keyword ("180 biryani") decides. */
function segmentType(st: string, globalType: TxType | null): TxType | null {
  const type = detectType(st) ?? globalType;
  if (type) return type;
  if (guessCategory(st, 'EXPENSE')) return 'EXPENSE';
  if (guessCategory(st, 'INCOME')) return 'INCOME';
  return null;
}

const TO_ACCOUNT = /\b(?:to|into)\s+(?:my\s+)?([a-z]+(?:\s+[a-z]+)?)\s*(?:account|a\/c|wallet)?\b/;
const FROM_ACCOUNT = /\bfrom\s+(?:my\s+)?([a-z]+(?:\s+[a-z]+)?)\s*(?:account|a\/c|wallet)?\b/;

interface SegmentResult {
  tx: AiTransaction;
  missingType: boolean;
  lowConfidence: boolean;
  needsConfirmation: boolean;
}

function segmentTransaction(
  input: InterpretInput,
  f: MessageFacts,
  segment: string,
  amounts: FoundAmount[],
): SegmentResult {
  const st = segment.toLowerCase();
  const type = segmentType(st, f.globalType);
  const kind = type === 'INCOME' ? 'INCOME' : 'EXPENSE';
  const category =
    type === 'TRANSFER'
      ? null
      : (findCategoryMention(st, kind === 'INCOME' ? input.categories.income : input.categories.expense) ??
        guessCategory(st, kind) ??
        guessCategory(f.t, kind));
  const isPerson = PERSON.test(st) || f.person;
  const isTransfer = type === 'TRANSFER';
  const toAccount = isTransfer ? (TO_ACCOUNT.exec(st)?.[1] ?? null) : null;
  return {
    tx: {
      amount_text: amounts[0]!.text,
      amount: toAmountString(amounts[0]!.value),
      currency: /\$|\busd\b|dollars?/.test(st) ? 'USD' : null,
      type,
      category,
      description: describe(segment, amounts, f.dateMatch?.text ?? null) ?? category,
      merchant: merchant(segment),
      payment_method: paymentMethod(st) ?? f.pm,
      date_text: f.dateMatch?.text ?? null,
      date: f.date,
      from_account: isTransfer ? (FROM_ACCOUNT.exec(st)?.[1] ?? null) : null,
      to_account: toAccount?.replace(/\s+(account|a\/c)$/, '') ?? null,
      counterparty_is_person: isPerson,
    },
    missingType: !type,
    lowConfidence: Boolean(type && type !== 'TRANSFER' && !category),
    // Money to/from a person is confirmed unless the purpose is clear ("paid dad 500 for groceries").
    needsConfirmation: isPerson && (type === 'INCOME' || type === 'EXPENSE') && !guessCategory(st, kind),
  };
}

/**
 * Transaction extraction for one message (or one line of a list).
 * `r` is the empty interpretation to fill.
 */
export function transactionsFrom(input: InterpretInput, text: string, r: AiInterpretation): AiInterpretation {
  const f = messageFacts(input, text);
  if (findAmounts(text).length === 0) return askForAmount(f, r);

  const results = segmentsByAmount(text).map(({ segment, amounts }) =>
    segmentTransaction(input, f, segment, amounts),
  );
  const transactions = results.map((x) => x.tx);
  const missingType = results.some((x) => x.missingType);
  return {
    ...r,
    intent: 'CREATE_TRANSACTION',
    transactions,
    missing_fields: missingType ? ['type'] : [],
    clarification_question: missingType
      ? `Was ${transactions.map((x) => `₹${x.amount_text?.replace(/^₹\s*/, '')}`).join(' and ')} money you spent or money you received?`
      : null,
    requires_confirmation: results.some((x) => x.needsConfirmation) || input.source === 'VOICE',
    confidence: results.some((x) => x.lowConfidence) ? 0.6 : 0.9,
  };
}

// ---------------------------------------------------------------------------
// Multi-line lists ("groceries 200\nlunch 150\nauto 60")
// ---------------------------------------------------------------------------

const LIST_PREFIX = /^\s*(?:[-*•·▪>]+|\(?\d{1,2}[.)](?=\s))\s*/;
const QUANTITY_PREFIX = /^(\d{1,2})\s*(?:x\s*)?(?=[a-z])/i;
export const MAX_LIST_ITEMS = 50;

/** Date and type set by header lines ("Yesterday:", "Income:") for the lines below them. */
interface ListHeader {
  date: DateMatch | null;
  type: TxType | null;
}

function readHeader(line: string, today: Ymd, prev: ListHeader): ListHeader {
  const lower = line.toLowerCase();
  return {
    date: findDateInText(lower, today) ?? prev.date,
    type: detectType(lower) ?? (/\b(income|earnings|received)\b/i.test(line) ? 'INCOME' : prev.type),
  };
}

/** A bare "item amount" line is an expense unless the header or the words say income. */
function applyHeader(tx: AiTransaction, line: string, header: ListHeader): void {
  if (!tx.type) {
    const income = header.type === 'INCOME' || guessCategory(line, 'INCOME') !== null;
    tx.type = header.type ?? (income ? 'INCOME' : 'EXPENSE');
    if (tx.type === 'INCOME' && !tx.category) tx.category = guessCategory(line, 'INCOME');
    if (tx.type === 'EXPENSE' && !tx.category) tx.category = guessCategory(line, 'EXPENSE');
  }
  if (!tx.date_text && header.date) {
    tx.date_text = header.date.text;
    tx.date = header.date.date;
  }
}

/**
 * A message with several lines is read line by line: every line with an
 * amount is one transaction; lines without an amount are headers whose date
 * ("Yesterday:") and type ("Income:", "Spent today:") apply to the lines below.
 * Returns null when the text is not a list.
 */
export function interpretList(input: InterpretInput, raw: string): AiInterpretation | null {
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

  let header: ListHeader = { date: null, type: null };
  let confirm = false;
  let lowConfidence = false;
  for (const original of lines) {
    const amounts = findAmounts(original).length;
    if (amounts === 0) {
      header = readHeader(original, input.today, header);
      continue;
    }
    // "2 samosa 30": a leading small number before an item word is a quantity.
    const line = amounts > 1 ? original.replace(QUANTITY_PREFIX, '') : original;
    const one = transactionsFrom({ ...input, text: line, pending: null }, line, emptyInterpretation());
    for (const tx of one.transactions) {
      applyHeader(tx, line, header);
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
