/**
 * Calendar-date helpers. A calendar date is a 'YYYY-MM-DD' string (Ymd) in the
 * *user's* timezone. Arithmetic is done on UTC-midnight Dates, which is exact
 * for calendar math (no DST involvement).
 */
export type Ymd = string;

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;
export const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export function isValidYmd(s: string): boolean {
  const m = YMD_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo) && y >= 1900 && y <= 2200;
}

export function ymd(y: number, m: number, d: number): Ymd {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function parts(date: Ymd): { y: number; m: number; d: number } {
  const m = YMD_RE.exec(date);
  if (!m) throw new Error(`invalid date ${date}`);
  return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
}

export function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Today's calendar date in an IANA timezone. */
export function localDate(timezone: string, instant: Date = new Date()): Ymd {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

/** Local wall-clock time "HH:mm" in an IANA timezone. */
export function localTime(timezone: string, instant: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(instant);
}

export function toDbDate(date: Ymd): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

export function fromDbDate(date: Date): Ymd {
  return date.toISOString().slice(0, 10);
}

export function addDays(date: Ymd, n: number): Ymd {
  const d = toDbDate(date);
  d.setUTCDate(d.getUTCDate() + n);
  return fromDbDate(d);
}

/** Adds months, clamping the day to the target month's length (31 Jan + 1 = 28/29 Feb). */
export function addMonths(date: Ymd, n: number, anchorDay?: number): Ymd {
  const { y, m, d } = parts(date);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return ymd(ny, nm, Math.min(anchorDay ?? d, daysInMonth(ny, nm)));
}

/** 0 = Sunday ... 6 = Saturday */
export function dayOfWeek(date: Ymd): number {
  return toDbDate(date).getUTCDay();
}

export function startOfIsoWeek(date: Ymd): Ymd {
  const dow = dayOfWeek(date);
  return addDays(date, dow === 0 ? -6 : 1 - dow);
}

export function startOfMonth(date: Ymd): Ymd {
  const { y, m } = parts(date);
  return ymd(y, m, 1);
}

export function endOfMonth(date: Ymd): Ymd {
  const { y, m } = parts(date);
  return ymd(y, m, daysInMonth(y, m));
}

export function diffDays(from: Ymd, to: Ymd): number {
  return Math.round((toDbDate(to).getTime() - toDbDate(from).getTime()) / 86_400_000);
}

export function* eachDay(start: Ymd, end: Ymd): Generator<Ymd> {
  for (let d = start; d <= end; d = addDays(d, 1)) yield d;
}

export function minYmd(a: Ymd, b: Ymd): Ymd {
  return a < b ? a : b;
}

export function maxYmd(a: Ymd, b: Ymd): Ymd {
  return a > b ? a : b;
}

/** DD-MM-YYYY, the display format used everywhere for Indian users. */
export function formatDate(date: Ymd): string {
  const { y, m, d } = parts(date);
  return `${String(d).padStart(2, '0')}-${String(m).padStart(2, '0')}-${y}`;
}

export function monthLabel(date: Ymd): string {
  const { y, m } = parts(date);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
