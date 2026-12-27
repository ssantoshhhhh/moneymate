import { findAmounts, type FoundAmount } from '../../../shared/utils/amounts.js';
import { CATEGORY_SYNONYMS } from '../../categories/category-keywords.js';
import type { AiTransaction } from '../ai.contract.js';

/** Vocabulary and small text helpers shared by the rule-based interpreter. */

export const QUESTION_START =
  /^(how|what|what's|whats|which|show|list|give|tell|compare|when|where|why|did|do|can|is|am|get|display|view|kitna|kitne|kitni|kya|kaha|kahan)\b/;
export const PERSON =
  /\b(dad|mom|mother|father|papa|mummy|amma|appa|friend|brother|sister|bro|sis|uncle|aunt|aunty|wife|husband|cousin|roommate|colleague)\b/;
export const MERCHANTS = [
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

export const FILLER = new Set([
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

export function titleCase(s: string): string {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

export function findCategoryMention(text: string, names: string[]): string | null {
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

export function paymentMethod(t: string): AiTransaction['payment_method'] {
  if (/\b(upi|gpay|google pay|phonepe|phone pe|paytm|bhim)\b/.test(t)) return 'UPI';
  if (/\bcredit card\b/.test(t)) return 'CREDIT_CARD';
  if (/\bdebit card\b/.test(t)) return 'DEBIT_CARD';
  if (/\bnet ?banking\b/.test(t)) return 'NET_BANKING';
  if (/\bin cash\b|\bcash\b/.test(t)) return 'CASH';
  return null;
}

export function merchant(text: string): string | null {
  const t = text.toLowerCase();
  const known = MERCHANTS.find((m) => new RegExp(`\\b${m}\\b`).test(t));
  if (known) return titleCase(known);
  const at = /\bat\s+([A-Z][\w&'-]*(?:\s+[A-Z][\w&'-]*){0,2})/.exec(text);
  return at ? at[1]!.trim() : null;
}

export function describe(segment: string, amounts: FoundAmount[], dateText: string | null): string | null {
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

export type TxType = 'INCOME' | 'EXPENSE' | 'REFUND' | 'TRANSFER';

export function detectType(t: string): TxType | null {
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
export function segmentsByAmount(text: string): { segment: string; amounts: FoundAmount[] }[] {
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
