import { findDateInText } from '../../../shared/utils/date-phrases.js';
import { addMonths, endOfMonth, MONTH_NAMES, parts, ymd, type Ymd } from '../../../shared/utils/dates.js';
import { titleCase } from './text-features.js';

/** Savings-goal phrases: "save 50000 for a bike by december". */

export function goalName(t: string): string | null {
  const m =
    /\b(?:for|towards|to)\s+(?:a\s+|an\s+|my\s+|the\s+)?([a-z][a-z ]{1,40}?)(?:\s+goal)?(?=\s+(?:by|in|within|before)\b|[.!?]|$)/.exec(
      t,
    ) ?? /\b([a-z]+(?:\s+[a-z]+)?)\s+goal\b/.exec(t);
  if (!m) return null;
  const name = m[1]!.replace(/\b(my|the|goal|fund)\b$/g, '').trim();
  return name && !/^\d/.test(name) ? titleCase(name === 'emergency' ? 'emergency fund' : name) : null;
}

export function targetDate(t: string, today: Ymd): { text: string; date: Ymd } | null {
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
