import { describe, expect, it } from 'vitest';
import {
  describeSchedule,
  firstOccurrence,
  nextOccurrence,
  occurrencesBetween,
  type ScheduleSpec,
} from '../../../src/modules/recurring/schedule.js';

const monthly = (anchorDay: number, startDate: string): ScheduleSpec => ({
  frequency: 'MONTHLY',
  interval: 1,
  anchorDay,
  startDate,
  endDate: null,
});

describe('recurrence', () => {
  it('first monthly occurrence on or after start', () => {
    expect(firstOccurrence(monthly(1, '2026-12-26'))).toBe('2027-01-01');
    expect(firstOccurrence(monthly(30, '2026-12-26'))).toBe('2026-12-30');
    expect(firstOccurrence(monthly(26, '2026-12-26'))).toBe('2026-12-26');
  });

  it('clamps month-end anchors and returns to the anchor afterwards', () => {
    const s = monthly(31, '2027-01-31');
    expect(occurrencesBetween(s, '2027-01-31', '2027-05-31')).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
      '2027-05-31',
    ]);
  });

  it('weekly on a weekday and daily intervals', () => {
    const w: ScheduleSpec = {
      frequency: 'WEEKLY',
      interval: 1,
      anchorDay: 1,
      startDate: '2026-12-26',
      endDate: null,
    };
    expect(firstOccurrence(w)).toBe('2026-12-28');
    expect(nextOccurrence(w, '2026-12-28')).toBe('2027-01-04');
    const d: ScheduleSpec = {
      frequency: 'DAILY',
      interval: 2,
      anchorDay: null,
      startDate: '2026-12-26',
      endDate: '2026-12-30',
    };
    expect(occurrencesBetween(d, '2026-12-26', '2027-01-10')).toEqual([
      '2026-12-26',
      '2026-12-28',
      '2026-12-30',
    ]);
    expect(nextOccurrence(d, '2026-12-30')).toBeNull();
  });

  it('caps catch-up occurrences', () => {
    const d: ScheduleSpec = {
      frequency: 'DAILY',
      interval: 1,
      anchorDay: null,
      startDate: '2026-01-01',
      endDate: null,
    };
    expect(occurrencesBetween(d, '2026-01-01', '2026-12-31', 31)).toHaveLength(31);
  });

  it('describes schedules', () => {
    expect(describeSchedule({ frequency: 'MONTHLY', interval: 1, anchorDay: 1 })).toBe('monthly on day 1');
    expect(describeSchedule({ frequency: 'WEEKLY', interval: 2, anchorDay: 5 })).toBe(
      'every 2 weeks on Friday',
    );
  });
});
