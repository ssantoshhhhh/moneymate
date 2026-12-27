import {
  addDays,
  addMonths,
  dayOfWeek,
  daysInMonth,
  parts,
  ymd,
  type Ymd,
} from '../../shared/utils/dates.js';

export interface ScheduleSpec {
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  interval: number;
  /** MONTHLY: 1-31 (clamped to month end). WEEKLY: 0-6 (Sun-Sat). */
  anchorDay: number | null;
  startDate: Ymd;
  endDate: Ymd | null;
}

/**
 * First occurrence on or after `from` (pure). Occurrences are aligned to the
 * start date (every N days/weeks/months from the first occurrence).
 */
export function firstOccurrence(spec: ScheduleSpec): Ymd {
  const { frequency, anchorDay, startDate } = spec;
  if (frequency === 'WEEKLY' && anchorDay !== null) {
    const diff = (anchorDay - dayOfWeek(startDate) + 7) % 7;
    return addDays(startDate, diff);
  }
  if (frequency === 'MONTHLY' && anchorDay !== null) {
    const { y, m, d } = parts(startDate);
    const thisMonth = ymd(y, m, Math.min(anchorDay, daysInMonth(y, m)));
    return d <= Math.min(anchorDay, daysInMonth(y, m)) ? thisMonth : addMonths(ymd(y, m, 1), 1, anchorDay);
  }
  return startDate;
}

/** The occurrence after `current` (pure). Returns null past the end date. */
export function nextOccurrence(spec: ScheduleSpec, current: Ymd): Ymd | null {
  let next: Ymd;
  if (spec.frequency === 'DAILY') next = addDays(current, spec.interval);
  else if (spec.frequency === 'WEEKLY') next = addDays(current, 7 * spec.interval);
  else next = addMonths(current, spec.interval, spec.anchorDay ?? parts(spec.startDate).d);
  return spec.endDate && next > spec.endDate ? null : next;
}

/** All occurrences in [from, to], at most `cap` (catch-up after downtime). */
export function occurrencesBetween(spec: ScheduleSpec, from: Ymd, to: Ymd, cap = 31): Ymd[] {
  const out: Ymd[] = [];
  let d: Ymd | null = from;
  while (d && d <= to && out.length < cap) {
    if (!spec.endDate || d <= spec.endDate) out.push(d);
    d = nextOccurrence(spec, d);
  }
  return out;
}

export function describeSchedule(spec: Pick<ScheduleSpec, 'frequency' | 'interval' | 'anchorDay'>): string {
  const every = spec.interval > 1 ? `every ${spec.interval} ` : 'every ';
  if (spec.frequency === 'DAILY') return spec.interval > 1 ? `${every}days` : 'daily';
  if (spec.frequency === 'WEEKLY') {
    const day =
      spec.anchorDay !== null
        ? ` on ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][spec.anchorDay]}`
        : '';
    return `${spec.interval > 1 ? `${every}weeks` : 'weekly'}${day}`;
  }
  const day = spec.anchorDay !== null ? ` on day ${spec.anchorDay}` : '';
  return `${spec.interval > 1 ? `${every}months` : 'monthly'}${day}`;
}
