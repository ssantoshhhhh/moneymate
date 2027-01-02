import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { UserRecord } from '../../src/modules/users/user.service.js';
import { createHarness, type Harness } from '../helpers/conversation-harness.js';
import { hasDbAndRedis } from '../helpers/integration-env.js';

const HOUR = 60 * 60 * 1000;
/** 15:00 in Asia/Kolkata (UTC+05:30), inside the default 09-21 reminder hours. */
const AFTERNOON = new Date('2026-12-27T09:30:00Z');

describe.skipIf(!hasDbAndRedis)('hourly expense reminders', () => {
  let h: Harness;
  beforeAll(async () => {
    // The scheduler gets AFTERNOON explicitly, but the sender checks the 24 h
    // window against Date.now(): pin the wall clock to the same day (only Date
    // is faked; timers, Redis and BullMQ keep running normally).
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(AFTERNOON.getTime() + 90 * 60_000) });
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
    vi.useRealTimers();
  });

  const lastSeen = (u: UserRecord, at: Date) =>
    h.c.db.user.update({ where: { id: u.id }, data: { lastInboundAt: at } });
  const reminders = (u: UserRecord) =>
    h.c.db.notificationLog.findMany({
      where: { userId: u.id, type: 'EXPENSE_REMINDER' },
      orderBy: { createdAt: 'asc' },
    });

  async function userWithReminders(): Promise<UserRecord> {
    const u = await h.newUser();
    await h.say(u, 'spent 150 on lunch');
    expect((await h.say(u, '/hourly on'))[0]).toMatch(
      /^⏰ Hourly reminders on, 09:00-21:00 \(Asia\/Kolkata\)/,
    );
    return u;
  }

  it('sends one reminder per hour with today so far, and nothing twice', async () => {
    const u = await userWithReminders();
    await lastSeen(u, new Date(AFTERNOON.getTime() - 2 * HOUR));
    await h.c.scheduler.hourlyReminders(AFTERNOON);
    await h.c.scheduler.hourlyReminders(new Date(AFTERNOON.getTime() + 5 * 60_000)); // same hour
    const logs = await reminders(u);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ status: 'SENT', dedupeKey: `hourly:${u.id}:2026-12-27T15` });
    const msg = await h.c.db.whatsAppMessage.findUniqueOrThrow({
      where: { id: logs[0]!.outboundMessageId! },
    });
    expect(msg.textContent).toContain('⏰ Quick check-in: spent or received anything since 13:00?');
    expect(msg.textContent).toContain('/hourly off to stop');

    await h.c.scheduler.hourlyReminders(new Date(AFTERNOON.getTime() + HOUR)); // next hour
    expect(await reminders(u)).toHaveLength(2);
  });

  it('stays quiet outside the chosen hours', async () => {
    const u = await userWithReminders();
    const night = new Date('2026-12-27T17:30:00Z'); // 23:00 IST
    await lastSeen(u, new Date(night.getTime() - 2 * HOUR));
    await h.c.scheduler.hourlyReminders(night);
    expect(await reminders(u)).toHaveLength(0);

    expect((await h.say(u, '/hourly 8-23'))[0]).toContain('08:00-23:00');
    await lastSeen(u, new Date(night.getTime() - 2 * HOUR));
    await h.c.scheduler.hourlyReminders(night);
    expect(await reminders(u)).toHaveLength(1);
  });

  it('skips the hour when the user was active in it', async () => {
    const u = await userWithReminders();
    await lastSeen(u, new Date(AFTERNOON.getTime() - 20 * 60_000));
    await h.c.scheduler.hourlyReminders(AFTERNOON);
    expect(await reminders(u)).toHaveLength(0);
  });

  it('never sends (or pays for) a template when the 24 h window is closed', async () => {
    const u = await userWithReminders();
    await lastSeen(u, new Date(AFTERNOON.getTime() - 25 * HOUR));
    await h.c.scheduler.hourlyReminders(AFTERNOON);
    expect(await reminders(u)).toHaveLength(0);
  });

  it('is off until turned on, and can be turned off again', async () => {
    const u = await h.newUser();
    await lastSeen(u, new Date(AFTERNOON.getTime() - 2 * HOUR));
    await h.c.scheduler.hourlyReminders(AFTERNOON);
    expect(await reminders(u)).toHaveLength(0);
    expect((await h.say(u, '/hourly'))[0]).toMatch(/^Hourly reminder is off/);
    await h.say(u, '/hourly on');
    expect((await h.say(u, '/hourly off'))[0]).toBe('Hourly reminders turned off.');
    await lastSeen(u, new Date(AFTERNOON.getTime() - 2 * HOUR));
    await h.c.scheduler.hourlyReminders(AFTERNOON);
    expect(await reminders(u)).toHaveLength(0);
  });

  it('understands hour ranges and shows them in /settings', async () => {
    const u = await h.newUser();
    expect((await h.say(u, '/hourly 9am-9pm'))[0]).toContain('09:00-21:00');
    expect((await h.say(u, '/hourly 22-8'))[0]).toMatch(/^Use \/hourly on, \/hourly off, or hours like/);
    expect((await h.say(u, '/hourly sometimes'))[0]).toMatch(/^Use \/hourly on/);
    expect((await h.say(u, '/settings'))[0]).toContain('Hourly reminder: on, 09:00-21:00');
  });
});
