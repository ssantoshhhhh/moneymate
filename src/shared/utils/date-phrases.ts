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

// ---------------------------------------------------------------------------
// Single dates ("yesterday", "last friday", "25 dec", "25-12-2026")
// ---------------------------------------------------------------------------

/** Returned by a rule to stop the search with "no date" (instead of trying later rules). */
const STOP = Symbol('stop');

/** A regex and how to turn its match into a value; `undefined` means "try the next rule". */
interface Rule<T> {
  rx: RegExp;
  build: (m: RegExpExecArray, today: Ymd, t: string) => T | typeof STOP | undefined;
}

function countWord(w: string): number {
  return /^\d+$/.test(w) ? Number(w) : NUMBER_WORDS[w]!;
}

/** A month/day with an optional explicit year (else its most recent past occurrence). */
function monthDay(month: number, day: number, year: string | undefined, today: Ymd): Ymd | null {
  return buildDate(year ? Number(year) : pastYearFor(month, day, today), month, day);
}

const DATE_RULES: Rule<Ymd | null>[] = [
  { rx: /\bday before yesterday\b/, build: (_m, today) => addDays(today, -2) },
  { rx: /\b(yesterday|yday|kal)\b/, build: (_m, today) => addDays(today, -1) },
  { rx: /\b(today|aaj|tonight|this morning|this evening)\b/, build: (_m, today) => today },
  {
    rx: /\b(\d{1,2}|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+days?\s+ago\b/,
    build: (m, today) => addDays(today, -countWord(m[1]!)),
  },
  {
    // "last week" as a single date is ambiguous - callers treat it as needing confirmation.
    rx: /\b(last|a)\s+week\b/,
    build: (_m, _today, t) =>
      /\bago\b|\blast week\b/.test(t) && !/\bthis week\b/.test(t) ? STOP : undefined,
  },
  {
    // "on monday", "last friday", "this tuesday" -> most recent such day (today counts only for "today").
    rx: new RegExp(`\\b(?:(last|this|on|past)\\s+)?(${WEEKDAY_ALT})\\b`),
    build: (m, today) => {
      const diff = (dayOfWeek(today) - WEEKDAYS[m[2]!]! + 7) % 7;
      return addDays(today, -(diff === 0 && m[1] === 'last' ? 7 : diff));
    },
  },
  // Numeric, day first: ISO 2026-12-25; 25-12-2026, 25/12/26, 25.12.2026; "on 25/12".
  { rx: /\b(\d{4})-(\d{1,2})-(\d{1,2})\b/, build: (m) => buildDate(+m[1]!, +m[2]!, +m[3]!) ?? undefined },
  {
    rx: /\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/,
    build: (m) => buildDate(+m[3]!, +m[2]!, +m[1]!) ?? undefined,
  },
  {
    rx: /\bon\s+(\d{1,2})[-/](\d{1,2})\b/,
    build: (m, today) => {
      const [day, month] = [+m[1]!, +m[2]!];
      return (
        (month >= 1 && month <= 12 ? buildDate(pastYearFor(month, day, today), month, day) : null) ??
        undefined
      );
    },
  },
  // "25th dec", "25 december 2026", "dec 25", "december 25th, 2026"
  {
    rx: new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_ALT})\\b\\.?(?:,?\\s+(\\d{4}))?`),
    build: (m, today) => monthDay(MONTHS[m[2]!]!, +m[1]!, m[3], today) ?? undefined,
  },
  {
    rx: new RegExp(`\\b(${MONTH_ALT})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`),
    build: (m, today) => monthDay(MONTHS[m[1]!]!, +m[2]!, m[3], today) ?? undefined,
  },
  {
    // "on the 5th" -> this month (or last month if that day is still ahead)
    rx: /\bon\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/,
    build: (m, today) => {
      const day = +m[1]!;
      const { y, m: mo } = parts(today);
      const d = buildDate(y, mo, day);
      if (!d || d <= today) return d ?? undefined;
      const prev = parts(addMonths(startOfMonth(today), -1));
      return buildDate(prev.y, prev.m, day) ?? undefined;
    },
  },
];

/** First rule that yields a value wins; STOP ends the search with null. */
function firstMatch<T>(rules: Rule<T>[], t: string, today: Ymd): { value: T; m: RegExpExecArray } | null {
  for (const rule of rules) {
    const m = rule.rx.exec(t);
    if (!m) continue;
    const value = rule.build(m, today, t);
    if (value === STOP) return null;
    if (value !== undefined) return { value, m };
  }
  return null;
}

/**
 * Finds a single-day reference inside free text, e.g. a transaction message.
 * Returns null when the text has no date phrase (caller defaults to today).
 */
export function findDateInText(text: string, today: Ymd): DateMatch | null {
  const found = firstMatch(DATE_RULES, text.toLowerCase(), today);
  return found?.value ? { date: found.value, text: found.m[0] } : null;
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

const ok = (period: Period): PeriodResult => ({ ok: true, period });

function monthPeriod(y: number, m: number): Period {
  const start = ymd(y, m, 1);
  return { start, end: endOfMonth(start), kind: 'MONTHLY', label: `${MONTH_NAMES[m - 1]} ${y}` };
}

function thisMonth(today: Ymd): Period {
  const { y, m } = parts(today);
  return monthPeriod(y, m);
}

function lastMonth(today: Ymd): Period {
  const { y, m } = parts(addMonths(startOfMonth(today), -1));
  return monthPeriod(y, m);
}

/** ISO week (Monday-Sunday) starting at `start`, labelled "This week (…)" / "Last week (…)". */
function weekPeriod(start: Ymd, name: string): Period {
  const end = addDays(start, 6);
  return { start, end, kind: 'WEEKLY', label: `${name} (${fmt(start)} to ${fmt(end)})` };
}

function quarterPeriod(y: number, q: number): Period {
  const start = ymd(y, (q - 1) * 3 + 1, 1);
  return { start, end: endOfMonth(addMonths(start, 2)), kind: 'QUARTERLY', label: `Q${q} ${y}` };
}

function yearPeriod(y: number): Period {
  return { start: ymd(y, 1, 1), end: ymd(y, 12, 31), kind: 'YEARLY', label: `Year ${y}` };
}

function dayPeriod(d: Ymd, label: string): Period {
  return { start: d, end: d, kind: 'DAILY', label };
}

/** "from X to Y" / "between X and Y" with any single-date form on either side. */
function rangePeriod(startText: string, endText: string, today: Ymd): PeriodResult {
  const start = parseDateExpression(startText, today);
  let end = parseDateExpression(endText, today);
  // "from December 1 to 15" -> end inherits month/year
  if (start && !end && /^\d{1,2}(st|nd|rd|th)?$/.test(endText.trim())) {
    const { y, m } = parts(start);
    end = buildDate(y, m, Number(endText.replace(/\D/g, '')));
  }
  if (!start || !end)
    return { ok: false, reason: 'invalid', message: 'I could not understand one of the dates.' };
  // Year-less starts that ended up after the end belong to the previous year ("Nov 15 to Jan 10").
  const s = start > end && !/\d{4}/.test(startText) ? addMonths(start, -12) : start;
  if (s > end) return { ok: false, reason: 'invalid', message: 'The start date is after the end date.' };
  return ok({ start: s, end, kind: 'CUSTOM', label: `${fmt(s)} to ${fmt(end)}` });
}

/** "last 7 days", "past 2 weeks", "previous three months" (ending today). */
function trailingPeriod(n: number, unit: string, today: Ymd): PeriodResult {
  if (n < 1 || n > 366) return { ok: false, reason: 'invalid' };
  const days = unit === 'day' ? n : unit === 'week' ? n * 7 : 0;
  const start = days ? addDays(today, -(days - 1)) : addDays(addMonths(today, -n), 1);
  return ok({ start, end: today, kind: 'CUSTOM', label: `Last ${n} ${unit}${n > 1 ? 's' : ''}` });
}

/** "<month> [year]"; "may" is also a verb, so it needs a year or report-ish context. */
function namedMonth(m: RegExpExecArray, today: Ymd, t: string): PeriodResult | undefined {
  const [word, year] = [m[1]!, m[2]];
  const mayIsMonth =
    word !== 'may' ||
    Boolean(year) ||
    /\b(in|for|of|during|since|last|this)\s+may\b|\bmay\s+(report|expenses?|income|statement|summary|month)\b|^may$/.test(
      t,
    );
  if (!mayIsMonth) return undefined;
  const month = MONTHS[word]!;
  let y = year ? Number(year) : parts(today).y;
  if (!year && ymd(y, month, 1) > today) y -= 1; // "December" in January means last December
  return ok(monthPeriod(y, month));
}

const QUARTER_WORDS = ['first', 'second', 'third', 'fourth'];

/** Tried in order: explicit ranges, Hinglish, days, trailing spans, weeks, quarters, months, years. */
const PERIOD_RULES: Rule<PeriodResult>[] = [
  {
    rx: /\b(?:from|between)\s+(.+?)\s+(?:to|till|until|and|-)\s+(.+?)(?:\s+(?:in|as)\s+(?:excel|pdf).*)?$/,
    build: (m, today) => rangePeriod(m[1]!, m[2]!, today),
  },
  { rx: /\b(is|iss) (mahine|mahina)\b/, build: (_m, today) => ok(thisMonth(today)) },
  { rx: /\b(pichle|pichhle) (mahine|mahina)\b/, build: (_m, today) => ok(lastMonth(today)) },
  {
    rx: /\b(is|iss) (hafte|hafta)\b/,
    build: (_m, today) => ok(weekPeriod(startOfIsoWeek(today), 'This week')),
  },
  { rx: /\btoday\b|\bdaily\b|\baaj\b/, build: (_m, today) => ok(dayPeriod(today, `Today (${fmt(today)})`)) },
  {
    rx: /\byesterday\b/,
    build: (_m, today) => {
      const d = addDays(today, -1);
      return ok(dayPeriod(d, `Yesterday (${fmt(d)})`));
    },
  },
  {
    rx: /\b(?:last|past|previous)\s+(\d{1,3}|a|one|two|three|four|five|six|seven|ten|twelve)\s+(day|week|month)s?\b/,
    build: (m, today) => trailingPeriod(countWord(m[1]!), m[2]!, today),
  },
  {
    rx: /\b(this|current) week\b|\bweekly\b|\bthis week'?s?\b/,
    build: (_m, today) => ok(weekPeriod(startOfIsoWeek(today), 'This week')),
  },
  {
    rx: /\b(last|previous) week\b/,
    build: (_m, today) => ok(weekPeriod(addDays(startOfIsoWeek(today), -7), 'Last week')),
  },
  {
    rx: /\bq([1-4])\b(?:\s*(\d{4}))?|\b(first|second|third|fourth) quarter\b(?:\s+(?:of\s+)?(\d{4}))?/,
    build: (m, today) => {
      const q = m[1] ? Number(m[1]) : QUARTER_WORDS.indexOf(m[3]!) + 1;
      return ok(quarterPeriod(Number(m[2] ?? m[4] ?? parts(today).y), q));
    },
  },
  {
    rx: /\b(this|current) quarter\b|\bquarterly\b/,
    build: (_m, today) => {
      const { y, m } = parts(today);
      return ok(quarterPeriod(y, Math.floor((m - 1) / 3) + 1));
    },
  },
  {
    rx: /\b(this|current) month\b|\bmonthly\b|\bthis month'?s\b/,
    build: (_m, today) => ok(thisMonth(today)),
  },
  { rx: /\b(last|previous) month\b/, build: (_m, today) => ok(lastMonth(today)) },
  { rx: new RegExp(`\\b(${MONTH_ALT})\\b\\.?(?:\\s*,?\\s*(\\d{4}))?`), build: namedMonth },
  {
    rx: /\b(this|current) year\b|\byearly\b|\bannual\b/,
    build: (_m, today, t) => (/\b(19|20)\d{2}\b/.test(t) ? undefined : ok(yearPeriod(parts(today).y))),
  },
  { rx: /\b(last|previous) year\b/, build: (_m, today) => ok(yearPeriod(parts(today).y - 1)) },
  { rx: /\b((?:19|20)\d{2})\b/, build: (m) => ok(yearPeriod(Number(m[1]))) },
];

/**
 * Resolve a period phrase. Supports: today, yesterday, this/last week,
 * this/last month, <month> [year], last N days/weeks/months, this/last year,
 * <year>, Q1-Q4 [year], "from X to Y" / "between X and Y" with any single-date
 * form, and finally a single date ("on 25 Dec") as a one-day period.
 */
export function parsePeriod(input: string, today: Ymd): PeriodResult {
  const t = input.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!t) return { ok: false, reason: 'none' };
  const found = firstMatch(PERIOD_RULES, t, today);
  if (found) return found.value;
  const single = findDateInText(t, today);
  return single ? ok(dayPeriod(single.date, fmt(single.date))) : { ok: false, reason: 'none' };
}

function fmt(d: Ymd): string {
  const { y, m, d: day } = parts(d);
  return `${String(day).padStart(2, '0')}-${String(m).padStart(2, '0')}-${y}`;
}
