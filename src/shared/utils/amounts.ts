import { money, type MoneyValue } from './money.js';

/**
 * Deterministic amount parsing for informal Indian English:
 *   "200", "₹1,00,000", "Rs. 250.50", "20k", "1.5 lakh", "2 crore", "15000/-",
 *   "5 thousand", "five hundred", "two lakh fifty thousand".
 *
 * This is the backend's independent check on AI output: an amount is only
 * accepted if it can be derived from the user's own words.
 */

const MULTIPLIERS: Record<string, number> = {
  k: 1_000,
  thousand: 1_000,
  thousands: 1_000,
  grand: 1_000,
  l: 100_000,
  lakh: 100_000,
  lakhs: 100_000,
  lac: 100_000,
  lacs: 100_000,
  cr: 10_000_000,
  crore: 10_000_000,
  crores: 10_000_000,
};

const SMALL: Record<string, number> = {
  zero: 0,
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
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  a: 1,
  an: 1,
};
const SCALE_WORDS: Record<string, number> = { hundred: 100, ...MULTIPLIERS };
delete (SCALE_WORDS as Record<string, number | undefined>).k;
delete (SCALE_WORDS as Record<string, number | undefined>).l;
delete (SCALE_WORDS as Record<string, number | undefined>).cr;

const NUMERIC_RE =
  /(?:₹|\brs\.?|\binr)?\s*(\d{1,3}(?:,\d{2,3})+|\d+)(?:\.(\d{1,2}))?\s*(k|thousands?|grand|lakhs?|lacs?|crores?|cr)?(?![a-z0-9])(?:\s*\/-)?/gi;

/** Remove things that look numeric but are not amounts: dates, times, ordinals, phone numbers. */
function stripNonAmounts(text: string): string {
  return (
    text
      .replace(/\b\d{1,4}[-/.]\d{1,2}[-/.]\d{2,4}\b/g, ' ') // 01-11-2026, 2026-11-01
      .replace(/\b\d{1,2}[-/]\d{1,2}\b(?![-/.]?\d)/g, (m) => (/[a-z]/i.test(m) ? m : ' ')) // 25/12
      .replace(/\b\d{1,2}:\d{2}\b/g, ' ') // 10:30
      .replace(/\b\d{1,2}(?:st|nd|rd|th)\b/gi, ' ') // 25th
      .replace(/\+?\d{10,}/g, ' ') // phone numbers / ids
      // durations: "3 days ago", "last 30 days", "in 6 months", "for 2 weeks"
      .replace(
        /\b(?:in|within|for|last|past|next|after)\s+\d{1,3}\s+(?:days?|weeks?|months?|years?)\b/gi,
        ' ',
      )
      .replace(/\b\d{1,3}\s+(?:days?|weeks?|months?|years?)\s+(?:ago|back|later|from now)\b/gi, ' ')
      // account / reference numbers: "account 123", "a/c no. 4567", "order #881"
      .replace(/\b(?:account|acct|a\/c|ac|order|ref|invoice|bill)\s*(?:no\.?|number|#)?\s*#?\d+\b/gi, ' ')
  );
}

export interface FoundAmount {
  text: string;
  value: MoneyValue;
  index: number;
}

/** All amounts mentioned in a text, in order of appearance. */
export function findAmounts(text: string): FoundAmount[] {
  const cleaned = stripNonAmounts(text.replace(/\u00A0/g, ' '));
  const found: FoundAmount[] = [];

  for (const m of cleaned.matchAll(NUMERIC_RE)) {
    const intPart = (m[1] ?? '').replace(/,/g, '');
    if (!intPart) continue;
    let value = money(m[2] ? `${intPart}.${m[2]}` : intPart);
    const mult = m[3]?.toLowerCase();
    if (mult && MULTIPLIERS[mult]) value = value.times(MULTIPLIERS[mult]);
    found.push({ text: m[0].trim(), value, index: m.index ?? 0 });
  }

  for (const w of findWordAmounts(cleaned)) found.push(w);
  return found.sort((a, b) => a.index - b.index).filter((f) => f.value.gt(0));
}

/** Parse a single amount expression; null if it is not exactly one amount. */
export function parseAmount(text: string): MoneyValue | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const all = findAmounts(trimmed);
  if (all.length !== 1) return null;
  return all[0]!.value;
}

/** Is `amount` supported by the user's text (exactly equal to an amount mentioned)? */
export function isAmountInText(amount: MoneyValue | string, text: string): boolean {
  const target = money(amount);
  return findAmounts(text).some((f) => f.value.eq(target));
}

function findWordAmounts(text: string): FoundAmount[] {
  const tokens = [...text.toLowerCase().matchAll(/[a-z]+/g)];
  const results: FoundAmount[] = [];
  let i = 0;
  while (i < tokens.length) {
    const start = i;
    let total = 0;
    let current = 0;
    let sawNumber = false;
    let sawRealWord = false;
    while (i < tokens.length) {
      const w = tokens[i]![0];
      if (w in SMALL) {
        if ((w === 'a' || w === 'an') && !(tokens[i + 1] && tokens[i + 1]![0] in SCALE_WORDS)) break;
        current += SMALL[w]!;
        sawNumber = true;
        if (w !== 'a' && w !== 'an') sawRealWord = true;
      } else if (w in SCALE_WORDS && sawNumber) {
        const scale = SCALE_WORDS[w]!;
        if (scale === 100) current *= 100;
        else {
          total += current * scale;
          current = 0;
        }
        sawRealWord = true;
      } else if (w === 'and' && sawNumber && tokens[i + 1] && tokens[i + 1]![0] in SMALL) {
        // "two hundred and fifty"
      } else break;
      i += 1;
    }
    const value = total + current;
    if (sawNumber && sawRealWord && value > 0 && i - start >= 1) {
      const first = tokens[start]!;
      const last = tokens[i - 1]!;
      const isSingleSmallWord = i - start === 1 && value < 10; // avoid "one" in "one coffee"
      if (!isSingleSmallWord) {
        results.push({
          text: text.slice(first.index ?? 0, (last.index ?? 0) + last[0].length),
          value: money(value),
          index: first.index ?? 0,
        });
      }
    }
    if (i === start) i += 1;
  }
  return results;
}
