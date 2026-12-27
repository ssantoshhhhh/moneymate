import type { DatabaseClient } from '../../config/database.js';
import type { NotificationPreference } from '../../generated/prisma/client.js';
import { ValidationError } from '../../shared/errors/app-error.js';
import { isValidTimezone } from '../../shared/utils/dates.js';
import type { UserRecord } from '../users/user.service.js';

const CURRENCIES = new Set(Intl.supportedValuesOf('currency'));

const TZ_ALIASES: Record<string, string> = {
  ist: 'Asia/Kolkata',
  india: 'Asia/Kolkata',
  kolkata: 'Asia/Kolkata',
  calcutta: 'Asia/Kolkata',
  dubai: 'Asia/Dubai',
  uae: 'Asia/Dubai',
  singapore: 'Asia/Singapore',
  london: 'Europe/London',
  uk: 'Europe/London',
  'new york': 'America/New_York',
  est: 'America/New_York',
  pst: 'America/Los_Angeles',
  utc: 'UTC',
};

/** User preferences changed through chat commands (audited). */
export class SettingsService {
  constructor(private readonly db: DatabaseClient) {}

  async setCurrency(user: UserRecord, code: string): Promise<UserRecord> {
    const c = code.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c) || !CURRENCIES.has(c))
      throw new ValidationError(
        `"${code}" isn't a currency code I know. Use a 3-letter code like INR, USD or EUR.`,
      );
    return this.update(user, { currency: c }, { currency: user.currency });
  }

  async setTimezone(user: UserRecord, tz: string): Promise<UserRecord> {
    const value = TZ_ALIASES[tz.trim().toLowerCase()] ?? tz.trim();
    if (!isValidTimezone(value))
      throw new ValidationError(
        `"${tz}" isn't a timezone I know. Use a name like Asia/Kolkata or Europe/London.`,
      );
    return this.update(user, { timezone: value }, { timezone: user.timezone });
  }

  async setName(user: UserRecord, name: string): Promise<UserRecord> {
    const clean = name
      .replace(/[*_~`]/g, '')
      .trim()
      .slice(0, 60);
    if (clean.length < 1) throw new ValidationError('Please tell me the name to use, e.g. /name Asha');
    return this.update(user, { fullName: clean }, { fullName: user.fullName });
  }

  async preferences(userId: string): Promise<NotificationPreference> {
    return this.db.notificationPreference.upsert({ where: { userId }, create: { userId }, update: {} });
  }

  async setPreference(
    userId: string,
    change: Partial<
      Pick<
        NotificationPreference,
        | 'dailySummaryEnabled'
        | 'dailySummaryTime'
        | 'monthlySummaryEnabled'
        | 'budgetAlertsEnabled'
        | 'recurringRemindersEnabled'
        | 'goalUpdatesEnabled'
        | 'hourlyReminderEnabled'
        | 'hourlyReminderStartHour'
        | 'hourlyReminderEndHour'
      >
    >,
  ): Promise<NotificationPreference> {
    const { hourlyReminderStartHour: from, hourlyReminderEndHour: to } = change;
    if ((from !== undefined) !== (to !== undefined) || (from !== undefined && !isHourRange(from, to!))) {
      throw new ValidationError('Use hours from 0 to 23, start before end, e.g. /hourly 9-21.');
    }
    if (change.dailySummaryTime !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(change.dailySummaryTime)) {
      throw new ValidationError('Use a 24-hour time like 21:00.');
    }
    await this.preferences(userId);
    return this.db.notificationPreference.update({ where: { userId }, data: change });
  }

  private async update(
    user: UserRecord,
    data: Partial<Pick<UserRecord, 'currency' | 'timezone' | 'fullName'>>,
    before: Record<string, unknown>,
  ): Promise<UserRecord> {
    return this.db.$transaction(async (tx) => {
      const updated = await tx.user.update({ where: { id: user.id }, data });
      await tx.auditLog.create({
        data: {
          userId: user.id,
          actor: 'USER',
          action: 'UPDATE',
          entityType: 'User',
          entityId: user.id,
          before: before as object,
          after: data as object,
        },
      });
      return updated;
    });
  }
}

/** Parses "21:00", "9pm", "9:30 pm" into HH:mm. */
export function parseClock(input: string): string | null {
  const m = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(input.trim());
  if (!m) return null;
  let h = Number(m[1]);
  const min = Number(m[2] ?? '0');
  const ap = m[3]?.toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function isHourRange(from: number, to: number): boolean {
  return Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to <= 23 && from <= to;
}

/**
 * "9-21", "9 to 21", "9am-9pm", "8:00-22:00" -> [startHour, endHour] (inclusive, 0-23);
 * null when it is not an hour range.
 */
export function parseHourRange(input: string): [number, number] | null {
  const m = /^(\d{1,2})(?::00)?\s*(am|pm)?\s*(?:-|to|–)\s*(\d{1,2})(?::00)?\s*(am|pm)?$/i.exec(input.trim());
  if (!m) return null;
  const hour = (h: string, ampm: string | undefined) => {
    const n = Number(h);
    if (!ampm) return n;
    if (n < 1 || n > 12) return NaN;
    return (n % 12) + (ampm.toLowerCase() === 'pm' ? 12 : 0);
  };
  const from = hour(m[1]!, m[2]);
  const to = hour(m[3]!, m[4]);
  return isHourRange(from, to) ? [from, to] : null;
}
