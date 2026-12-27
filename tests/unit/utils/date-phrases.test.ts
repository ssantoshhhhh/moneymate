import { describe, expect, it } from 'vitest';
import { findDateInText, parsePeriod } from '../../../src/shared/utils/date-phrases.js';
import {
  addMonths,
  formatDate,
  localDate,
  localTime,
  startOfIsoWeek,
} from '../../../src/shared/utils/dates.js';

const today = '2026-12-26'; // Saturday

describe('findDateInText', () => {
  it.each([
    ['spent 300 yesterday', '2026-12-25'],
    ['day before yesterday 200 on auto', '2026-12-24'],
    ['today lunch 200', '2026-12-26'],
    ['3 days ago paid 100', '2026-12-23'],
    ['last friday dinner 500', '2026-12-25'],
    ['on monday 200', '2026-12-21'],
    ['last saturday 50', '2026-12-19'],
    ['on 25-12-2026 spent 10', '2026-12-25'],
    ['on 01/11/2026', '2026-11-01'],
    ['25th dec 300', '2026-12-25'],
    ['december 5 groceries', '2026-12-05'],
    ['on 30th november 2025', '2025-11-30'],
    ['on 28 dec', '2025-12-28'], // future this year -> last year
    ['on the 5th', '2026-12-05'],
  ])('%s -> %s', (text, expected) => {
    expect(findDateInText(text, today)?.date).toBe(expected);
  });

  it('returns null when there is no date', () => {
    expect(findDateInText('spent 200 on lunch', today)).toBeNull();
  });
});

describe('parsePeriod', () => {
  const p = (s: string) => {
    const r = parsePeriod(s, today);
    return r.ok ? [r.period.start, r.period.end, r.period.kind] : [r.reason];
  };

  it.each([
    ['how much did I spend today', ['2026-12-26', '2026-12-26', 'DAILY']],
    ['this week', ['2026-12-21', '2026-12-27', 'WEEKLY']],
    ['last week', ['2026-12-14', '2026-12-20', 'WEEKLY']],
    ['this month', ['2026-12-01', '2026-12-31', 'MONTHLY']],
    ['last month', ['2026-11-01', '2026-11-30', 'MONTHLY']],
    ['Generate my December 2026 report', ['2026-12-01', '2026-12-31', 'MONTHLY']],
    ['my november expenses in excel', ['2026-11-01', '2026-11-30', 'MONTHLY']],
    ['february report', ['2026-02-01', '2026-02-28', 'MONTHLY']],
    ['last 30 days', ['2026-11-27', '2026-12-26', 'CUSTOM']],
    ['expense report for the last 90 days', ['2026-09-28', '2026-12-26', 'CUSTOM']],
    ['yearly report for 2026', ['2026-01-01', '2026-12-31', 'YEARLY']],
    ['this year', ['2026-01-01', '2026-12-31', 'YEARLY']],
    ['Q1 2026', ['2026-01-01', '2026-03-31', 'QUARTERLY']],
    ['report from 01-11-2026 to 15-12-2026', ['2026-11-01', '2026-12-15', 'CUSTOM']],
    ['from December 1 to December 15', ['2026-12-01', '2026-12-15', 'CUSTOM']],
    ['from December 1 to 15', ['2026-12-01', '2026-12-15', 'CUSTOM']],
    ['between January 1 and March 31', ['2026-01-01', '2026-03-31', 'CUSTOM']],
    ['from november 1 to december 15', ['2026-11-01', '2026-12-15', 'CUSTOM']],
  ])('%s', (text, expected) => {
    expect(p(text)).toEqual(expected);
  });

  it('rejects inverted ranges and gibberish', () => {
    expect(p('from 15-12-2026 to 01-11-2026')).toEqual(['invalid']);
    expect(p('generate my report')).toEqual(['none']);
    expect(p('from blah to bleh')).toEqual(['invalid']);
  });

  it('does not read the verb "may" as a month', () => {
    expect(p('I may spend more')).toEqual(['none']);
    expect(p('may report')).toEqual(['2026-05-01', '2026-05-31', 'MONTHLY']);
  });
});

describe('dates', () => {
  it('computes local date/time in a timezone', () => {
    const instant = new Date('2026-12-26T20:00:00Z'); // 01:30 next day in IST
    expect(localDate('Asia/Kolkata', instant)).toBe('2026-12-27');
    expect(localTime('Asia/Kolkata', instant)).toBe('01:30');
    expect(localDate('America/New_York', instant)).toBe('2026-12-26');
  });

  it('clamps month arithmetic to month length', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-02-28', 1, 31)).toBe('2026-03-31');
  });

  it('formats DD-MM-YYYY and finds ISO week start', () => {
    expect(formatDate('2026-12-05')).toBe('05-12-2026');
    expect(startOfIsoWeek('2026-12-27')).toBe('2026-12-21'); // Sunday -> Monday before
  });
});
