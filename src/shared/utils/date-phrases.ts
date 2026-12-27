import {
  addDays,
  addMonths,
  dayOfWeek,
  daysInMonth,
  endOfMonth,
  isValidYmd,
  MONTH_NAMES,
  parts,
  startOfIsoWeek,
  startOfMonth,
  WEEKDAY_NAMES,
  ymd,
  type Ymd,
} from './dates.js';

/**
 * Deterministic resolution of date and period phrases relative to "today"
 * in the user's timezone. Day-first (DD-MM-YYYY) is the default reading for
 * numeric dates (Indian convention).
 */

const MONTHS: Record<string, number> = {};
MONTH_NAMES.forEach((name, i) => {
  MONTHS[name.toLowerCase()] = i + 1;
  MONTHS[name.slice(0, 3).toLowerCase()] = i + 1;
});
MONTHS.sept = 9;
const MONTH_ALT = Object.keys(MONTHS)
  .sort((a, b) => b.length - a.length)
  .join('|');

const WEEKDAYS: Record<string, number> = {};
WEEKDAY_NAMES.forEach((name, i) => {
  WEEKDAYS[name.toLowerCase()] = i;
  WEEKDAYS[name.slice(0, 3).toLowerCase()] = i;
});
const WEEKDAY_ALT = Object.keys(WEEKDAYS)
  .sort((a, b) => b.length - a.length)
  .join('|');

const NUMBER_WORDS: Record<string, number> = {
  a: 1,
  an: 1,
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

export interface DateMatch {
  date: Ymd;
  text: string;
}

/** Year for a month/day without a year: the most recent occurrence not in the future. */
function pastYearFor(month: number, day: number, today: Ymd): number {
  const { y } = parts(today);
  const candidate = ymd(y, month, Math.min(day, daysInMonth(y, month)));
  return candidate > today ? y - 1 : y;
}

function buildDate(y: number, m: number, d: number): Ymd | null {
  if (y < 100) y += 2000;
  const s = ymd(y, m, d);
  return isValidYmd(s) ? s : null;
}

/**
 * Finds a single-day reference inside free text, e.g. a transaction message.
 * Returns null when the text has no date phrase (caller defaults to today).
 */
export function findDateInText(text: string, today: Ymd): DateMatch | null {
  const t = text.toLowerCase();
  let m: RegExpExecArray | null;

  if ((m = /\bday before yesterday\b/.exec(t))) return { date: addDays(today, -2), text: m[0] };
  if ((m = /\b(yesterday|yday|kal)\b/.exec(t))) return { date: addDays(today, -1), text: m[0] };
  if ((m = /\b(today|aaj|tonight|this morning|this evening)\b/.exec(t))) return { date: today, text: m[0] };

  if ((m = /\b(\d{1,2}|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+days?\s+ago\b/.exec(t))) {
    const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : NUMBER_WORDS[m[1]!]!;
    return { date: addDays(today, -n), text: m[0] };
  }
  if ((m = /\b(last|a)\s+week\b/.exec(t)) && /\bago\b|\blast week\b/.test(t) && !/\bthis week\b/.test(t)) {
    // "last week" as a single date is ambiguous - callers treat it as needing confirmation.
    return null;
  }

  // "on monday", "last friday", "this tuesday" -> most recent such day (today counts only for "today").
  if ((m = new RegExp(`\\b(?:(last|this|on|past)\\s+)?(${WEEKDAY_ALT})\\b`).exec(t))) {
    const target = WEEKDAYS[m[2]!]!;
    let diff = (dayOfWeek(today) - target + 7) % 7;
    if (diff === 0) diff = m[1] === 'last' ? 7 : 0;
    return { date: addDays(today, -diff), text: m[0] };
  }

  // Numeric: 25-12-2026, 25/12/26, 25.12.2026 (day first); ISO 2026-12-25.
  if ((m = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(t))) {
    const d = buildDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (d) return { date: d, text: m[0] };
  }
  if ((m = /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/.exec(t))) {
    const d = buildDate(Number(m[3]), Number(m[2]), Number(m[1]));
    if (d) return { date: d, text: m[0] };
  }
  if ((m = /\bon\s+(\d{1,2})[-/](\d{1,2})\b/.exec(t))) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    const d = month >= 1 && month <= 12 ? buildDate(pastYearFor(month, day, today), month, day) : null;
    if (d) return { date: d, text: m[0] };
  }

  // "25th dec", "25 december 2026", "dec 25", "december 25th, 2026"
  if (
    (m = new RegExp(
      `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_ALT})\\b\\.?(?:,?\\s+(\\d{4}))?`,
    ).exec(t))
  ) {
    const day = Number(m[1]);
    const month = MONTHS[m[2]!]!;
    const d = buildDate(m[3] ? Number(m[3]) : pastYearFor(month, day, today), month, day);
    if (d) return { date: d, text: m[0] };
  }
  if ((m = new RegExp(`\\b(${MONTH_ALT})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`).exec(t))) {
    const month = MONTHS[m[1]!]!;
    const day = Number(m[2]);
    const d = buildDate(m[3] ? Number(m[3]) : pastYearFor(month, day, today), month, day);
    if (d) return { date: d, text: m[0] };
  }
  // "on the 5th" -> this month (or last month if in the future)
  if ((m = /\bon\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/.exec(t))) {
    const day = Number(m[1]);
    const { y, m: mo } = parts(today);
    let d = buildDate(y, mo, day);
    if (d && d > today) d = buildDate(...ymdParts(addMonths(startOfMonth(today), -1)), day);
    if (d) return { date: d, text: m[0] };
  }
  return null;
}

function ymdParts(d: Ymd): [number, number] {
  const p = parts(d);
  return [p.y, p.m];
}

/** Parse a standalone date expression ("01-11-2026", "Nov 1", "1st November 2026"). */
export function parseDateExpression(text: string, today: Ymd): Ymd | null {
  return findDateInText(text, today)?.date ?? null;
}

// ---------------------------------------------------------------------------
// Periods (reports and queries)
// ---------------------------------------------------------------------------

export type PeriodKind = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'QUARTERLY' | 'YEARLY' | 'CUSTOM';

export interface Period {
  start: Ymd;
  /** Inclusive. */
  end: Ymd;
  kind: PeriodKind;
  label: string;
}

export type PeriodResult =
  { ok: true; period: Period } | { ok: false; reason: 'none' | 'ambiguous' | 'invalid'; message?: string };

function monthPeriod(y: number, m: number): Period {
  const start = ymd(y, m, 1);
  return { start, end: endOfMonth(start), kind: 'MONTHLY', label: `${MONTH_NAMES[m - 1]} ${y}` };
}

/**
 * Resolve a period phrase. Supports: today, yesterday, this/last week,
 * this/last month, <month> [year], last N days/weeks/months, this/last year,
 * <year>, Q1-Q4 [year], "from X to Y" / "between X and Y" with any single-date form.
 */
export function parsePeriod(input: string, today: Ymd): PeriodResult {
  const t = input.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!t) return { ok: false, reason: 'none' };
  let m: RegExpExecArray | null;

  // Explicit ranges first.
  if (
    (m =
      /\b(?:from|between)\s+(.+?)\s+(?:to|till|until|and|-)\s+(.+?)(?:\s+(?:in|as)\s+(?:excel|pdf).*)?$/.exec(
        t,
      ))
  ) {
    const startText = m[1]!;
    const endText = m[2]!;
    const start = parseDateExpression(startText, today);
    let end = parseDateExpression(endText, today);
    // "from December 1 to 15" -> end inherits month/year
    if (start && !end && /^\d{1,2}(st|nd|rd|th)?$/.test(endText.trim())) {
      const { y, m: mo } = parts(start);
      end = buildDate(y, mo, Number(endText.replace(/\D/g, '')));
    }
    if (!start || !end)
      return { ok: false, reason: 'invalid', message: 'I could not understand one of the dates.' };
    // Year-less starts that ended up after the end belong to the previous year ("Nov 15 to Jan 10").
    let s = start;
    if (s > end && !/\d{4}/.test(startText)) s = addMonths(s, -12);
    if (s > end) return { ok: false, reason: 'invalid', message: 'The start date is after the end date.' };
    return { ok: true, period: { start: s, end, kind: 'CUSTOM', label: `${fmt(s)} to ${fmt(end)}` } };
  }

  // Common Hinglish period phrases
  if (/\b(is|iss) (mahine|mahina)\b/.test(t)) {
    const { y, m: mo } = parts(today);
    return { ok: true, period: monthPeriod(y, mo) };
  }
  if (/\b(pichle|pichhle) (mahine|mahina)\b/.test(t)) {
    const { y, m: mo } = parts(addMonths(startOfMonth(today), -1));
    return { ok: true, period: monthPeriod(y, mo) };
  }
  if (/\b(is|iss) (hafte|hafta)\b/.test(t)) {
    const start = startOfIsoWeek(today);
    return {
      ok: true,
      period: {
        start,
        end: addDays(start, 6),
        kind: 'WEEKLY',
        label: `This week (${fmt(start)} to ${fmt(addDays(start, 6))})`,
      },
    };
  }
  if (/\btoday\b|\bdaily\b|\baaj\b/.test(t))
    return { ok: true, period: { start: today, end: today, kind: 'DAILY', label: `Today (${fmt(today)})` } };
  if (/\byesterday\b/.test(t)) {
    const d = addDays(today, -1);
    return { ok: true, period: { start: d, end: d, kind: 'DAILY', label: `Yesterday (${fmt(d)})` } };
  }

  if (
    (m =
      /\b(?:last|past|previous)\s+(\d{1,3}|a|one|two|three|four|five|six|seven|ten|twelve)\s+(day|week|month)s?\b/.exec(
        t,
      ))
  ) {
    const n = /^\d+$/.test(m[1]!) ? Number(m[1]) : NUMBER_WORDS[m[1]!]!;
    if (n < 1 || n > 366 * (m[2] === 'day' ? 1 : 1)) return { ok: false, reason: 'invalid' };
    const days = m[2] === 'day' ? n : m[2] === 'week' ? n * 7 : 0;
    const start = days ? addDays(today, -(days - 1)) : addDays(addMonths(today, -n), 1);
    return {
      ok: true,
      period: { start, end: today, kind: 'CUSTOM', label: `Last ${n} ${m[2]}${n > 1 ? 's' : ''}` },
    };
  }

  if (/\b(this|current) week\b|\bweekly\b|\bthis week'?s?\b/.test(t)) {
    const start = startOfIsoWeek(today);
    return {
      ok: true,
      period: {
        start,
        end: addDays(start, 6),
        kind: 'WEEKLY',
        label: `This week (${fmt(start)} to ${fmt(addDays(start, 6))})`,
      },
    };
  }
  if (/\b(last|previous) week\b/.test(t)) {
    const start = addDays(startOfIsoWeek(today), -7);
    return {
      ok: true,
      period: {
        start,
        end: addDays(start, 6),
        kind: 'WEEKLY',
        label: `Last week (${fmt(start)} to ${fmt(addDays(start, 6))})`,
      },
    };
  }

  if (
    (m = /\bq([1-4])\b(?:\s*(\d{4}))?|\b(first|second|third|fourth) quarter\b(?:\s+(?:of\s+)?(\d{4}))?/.exec(
      t,
    ))
  ) {
    const q = m[1] ? Number(m[1]) : ['first', 'second', 'third', 'fourth'].indexOf(m[3]!) + 1;
    const y = Number(m[2] ?? m[4] ?? parts(today).y);
    const start = ymd(y, (q - 1) * 3 + 1, 1);
    return {
      ok: true,
      period: { start, end: endOfMonth(addMonths(start, 2)), kind: 'QUARTERLY', label: `Q${q} ${y}` },
    };
  }
  if (/\b(this|current) quarter\b|\bquarterly\b/.test(t)) {
    const { y, m: mo } = parts(today);
    const q = Math.floor((mo - 1) / 3) + 1;
    const start = ymd(y, (q - 1) * 3 + 1, 1);
    return {
      ok: true,
      period: { start, end: endOfMonth(addMonths(start, 2)), kind: 'QUARTERLY', label: `Q${q} ${y}` },
    };
  }

  if (/\b(this|current) month\b|\bmonthly\b|\bthis month'?s\b/.test(t)) {
    const { y, m: mo } = parts(today);
    return { ok: true, period: monthPeriod(y, mo) };
  }
  if (/\b(last|previous) month\b/.test(t)) {
    const { y, m: mo } = parts(addMonths(startOfMonth(today), -1));
    return { ok: true, period: monthPeriod(y, mo) };
  }

  // "<month> [year]" e.g. "December 2026", "my november expenses", "dec"
  if ((m = new RegExp(`\\b(${MONTH_ALT})\\b\\.?(?:\\s*,?\\s*(\\d{4}))?`).exec(t))) {
    const word = m[1]!;
    // "may" is also a verb - only accept it with a year or report-ish context.
    const mayIsMonth =
      word !== 'may' ||
      Boolean(m[2]) ||
      /\b(in|for|of|during|since|last|this)\s+may\b|\bmay\s+(report|expenses?|income|statement|summary|month)\b|^may$/.test(
        t,
      );
    if (mayIsMonth) {
      const month = MONTHS[word]!;
      let y = m[2] ? Number(m[2]) : parts(today).y;
      if (!m[2] && ymd(y, month, 1) > today) y -= 1; // "December" in January means last December
      return { ok: true, period: monthPeriod(y, month) };
    }
  }

  if (/\b(this|current) year\b|\byearly\b|\bannual\b/.test(t) && !/\b(19|20)\d{2}\b/.test(t)) {
    const { y } = parts(today);
    return {
      ok: true,
      period: { start: ymd(y, 1, 1), end: ymd(y, 12, 31), kind: 'YEARLY', label: `Year ${y}` },
    };
  }
  if (/\b(last|previous) year\b/.test(t)) {
    const y = parts(today).y - 1;
    return {
      ok: true,
      period: { start: ymd(y, 1, 1), end: ymd(y, 12, 31), kind: 'YEARLY', label: `Year ${y}` },
    };
  }
  if ((m = /\b((?:19|20)\d{2})\b/.exec(t))) {
    const y = Number(m[1]);
    return {
      ok: true,
      period: { start: ymd(y, 1, 1), end: ymd(y, 12, 31), kind: 'YEARLY', label: `Year ${y}` },
    };
  }

  // A single date ("on 25 Dec") is a one-day period.
  const single = findDateInText(t, today);
  if (single)
    return {
      ok: true,
      period: { start: single.date, end: single.date, kind: 'DAILY', label: fmt(single.date) },
    };

  return { ok: false, reason: 'none' };
}

function fmt(d: Ymd): string {
  const { y, m, d: day } = parts(d);
  return `${String(day).padStart(2, '0')}-${String(m).padStart(2, '0')}-${y}`;
}
