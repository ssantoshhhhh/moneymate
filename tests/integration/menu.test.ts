import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UserRecord } from '../../src/modules/users/user.service.js';
import { LIMITS, toMetaPayload } from '../../src/modules/whatsapp/meta-cloud.provider.js';
import type { OutboundMessage } from '../../src/modules/whatsapp/whatsapp.types.js';
import { createHarness, type Harness } from '../helpers/conversation-harness.js';
import { hasDbAndRedis } from '../helpers/integration-env.js';

type ListMessage = Extract<OutboundMessage, { kind: 'list' }>;

/** /menu: every setting with its current value, as a WhatsApp list; taps change or explain them. */
describe.skipIf(!hasDbAndRedis)('/menu settings menu', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  async function openMenu(u: UserRecord, msg = '/menu'): Promise<ListMessage> {
    await h.say(u, msg);
    const reply = h.lastReplies[0]!;
    expect(reply.kind).toBe('list');
    return reply as ListMessage;
  }
  const row = (m: ListMessage, id: string) => m.sections.flatMap((s) => s.rows).find((r) => r.id === id)!;
  const prefs = (u: UserRecord) => h.c.settings.preferences(u.id);

  it('lists every setting with its current value', async () => {
    const u = await h.newUser({ name: 'Menu User' });
    const menu = await openMenu(u);
    expect(menu.body).toContain('⚙️ *Menu*');
    for (const line of [
      '• Daily summary: off',
      '• Hourly reminder: off',
      '• Monthly summary: on',
      '• Budget alerts: on',
      '• Recurring reminders: on',
      '*Profile:* Menu · INR · Asia/Kolkata',
    ])
      expect(menu.body).toContain(line);
    expect(menu.buttonLabel).toBe('Change a setting');
    expect(menu.sections.map((s) => s.title)).toEqual(['Notifications', 'Profile', 'More']);
    expect(menu.sections.flatMap((s) => s.rows.map((r) => r.id))).toEqual([
      'menu:daily',
      'menu:hourly',
      'menu:monthly',
      'menu:alerts',
      'menu:reminders',
      'menu:name',
      'menu:currency',
      'menu:timezone',
      'menu:money',
      'menu:data',
    ]);
    expect(row(menu, 'menu:hourly').description).toBe('Off · tap to turn on');
    expect(row(menu, 'menu:monthly').description).toBe('On · tap to turn off');
    expect(row(menu, 'menu:currency').description).toBe('INR');
  });

  it('fits WhatsApp list limits (Meta would reject anything larger)', async () => {
    const u = await h.newUser({ name: 'A Very Long Name For Testing Limits' });
    await h.say(u, '/hourly 9-21');
    await h.say(u, '/daily 21:00');
    const menu = await openMenu(u);
    const rows = menu.sections.flatMap((s) => s.rows);
    expect(rows.length).toBeLessThanOrEqual(LIMITS.listRows);
    expect(menu.body.length).toBeLessThanOrEqual(LIMITS.interactiveBody);
    for (const r of rows) {
      expect(r.title.length, r.title).toBeLessThanOrEqual(LIMITS.listRowTitle);
      expect((r.description ?? '').length, r.id).toBeLessThanOrEqual(LIMITS.listRowDescription);
    }
    expect(() => toMetaPayload(menu)).not.toThrow();
  });

  it('a tap on a notification switches it, and the menu shows the new value', async () => {
    const u = await h.newUser();
    const [on] = await h.tap(u, 'menu:hourly');
    expect(on).toMatch(/^⏰ Hourly reminders on, 09:00-21:00/);
    expect(on).toContain('Change the hours with e.g. /hourly 9-21. Send /menu to change something else.');
    expect((await prefs(u)).hourlyReminderEnabled).toBe(true);
    expect(row(await openMenu(u), 'menu:hourly').description).toBe('On, 09:00-21:00 · tap to turn off');

    expect((await h.tap(u, 'menu:hourly'))[0]).toBe(
      'Hourly reminders turned off.\n\nSend /menu to change something else.',
    );
    expect((await prefs(u)).hourlyReminderEnabled).toBe(false);

    expect((await h.tap(u, 'menu:daily'))[0]).toMatch(/^📬 I'll send your daily summary at 21:00/);
    expect((await h.tap(u, 'menu:monthly'))[0]).toMatch(/^Monthly summary turned off\./);
    expect((await h.tap(u, 'menu:alerts'))[0]).toMatch(/^Budget alerts turned off\./);
    expect((await h.tap(u, 'menu:reminders'))[0]).toMatch(/^Recurring reminders turned off\./);
    expect(await prefs(u)).toMatchObject({
      dailySummaryEnabled: true,
      monthlySummaryEnabled: false,
      budgetAlertsEnabled: false,
      recurringRemindersEnabled: false,
    });
  });

  it('explains how to change settings that need a value', async () => {
    const u = await h.newUser({ name: 'Asha Rao' });
    expect((await h.tap(u, 'menu:name'))[0]).toMatch(/^👤 I call you Asha\. To change it, send \/name/);
    expect((await h.tap(u, 'menu:currency'))[0]).toMatch(/^💱 Your currency is INR\. .*\/currency USD/);
    expect((await h.tap(u, 'menu:timezone'))[0]).toMatch(/^🕒 Your timezone is Asia\/Kolkata\./);
    expect((await h.tap(u, 'menu:money'))[0]).toContain('/addaccount bank HDFC 25000');
    expect((await h.tap(u, 'menu:data'))[0]).toContain('/export - download everything as a file');
    expect((await h.tap(u, 'menu:unknown'))[0]).toMatch(/no longer available/);
  });

  it('opens from "menu" without the slash; /help still shows the help text', async () => {
    const u = await h.newUser();
    expect((await openMenu(u, 'Menu')).body).toContain('⚙️ *Menu*');
    expect((await h.say(u, '/help'))[0]).toMatch(/^\*MoneyMate\*/);
    expect((await h.say(u, '/start'))[0]).toMatch(/^\*MoneyMate\*/);
  });
});
