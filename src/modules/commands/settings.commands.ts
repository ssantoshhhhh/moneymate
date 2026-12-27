import { text } from '../conversation/deps.js';
import * as replies from '../conversation/replies.js';
import { parseClock, parseHourRange } from '../settings/settings.service.js';
import { OFF, ON, type CommandSpec } from './command.types.js';

/** On/off notification switches: command -> preference flag + label. */
const TOGGLES = {
  monthly: { key: 'monthlySummaryEnabled', label: 'Monthly summary' },
  alerts: { key: 'budgetAlertsEnabled', label: 'Budget alerts' },
  reminders: { key: 'recurringRemindersEnabled', label: 'Recurring reminders' },
} as const;
type Toggle = keyof typeof TOGGLES;

const onOff = (enabled: boolean) => (enabled ? 'on' : 'off');

const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
/** "09:00-21:00" for the reminder hours. */
const hourRange = (p: { hourlyReminderStartHour: number; hourlyReminderEndHour: number }) =>
  `${hh(p.hourlyReminderStartHour)}-${hh(p.hourlyReminderEndHour)}`;

/** Profile and notification preferences. */
export const settingsCommands: CommandSpec[] = [
  {
    names: ['settings'],
    run: async ({ ctx, deps }) => {
      const u = ctx.user;
      const p = await deps.settings.preferences(u.id);
      const daily = p.dailySummaryEnabled ? `on at ${p.dailySummaryTime}` : 'off';
      const hourly = p.hourlyReminderEnabled ? `on, ${hourRange(p)}` : 'off';
      return [
        text(
          [
            '⚙️ *Your settings*',
            '',
            `Name: ${u.fullName ?? '-'} (/name)`,
            `Currency: ${u.currency} (/currency INR)`,
            `Timezone: ${u.timezone} (/timezone Asia/Kolkata)`,
            `Daily summary: ${daily} (/daily 21:00 or /daily off)`,
            `Hourly reminder: ${hourly} (/hourly on|off or /hourly 9-21)`,
            `Monthly summary: ${onOff(p.monthlySummaryEnabled)} (/monthly on|off)`,
            `Budget alerts: ${onOff(p.budgetAlertsEnabled)} (/alerts on|off)`,
            `Recurring reminders: ${onOff(p.recurringRemindersEnabled)} (/reminders on|off)`,
          ].join('\n'),
        ),
      ];
    },
  },
  {
    names: ['currency'],
    run: async ({ ctx, args, deps }) => {
      if (!args) return [text(`Your currency is ${ctx.user.currency}. Change it with e.g. /currency USD`)];
      const { currency } = await deps.settings.setCurrency(ctx.user, args);
      return [
        text(
          `💱 Currency set to ${currency}. Existing transactions keep their original currency; totals only include ${currency} amounts.`,
        ),
      ];
    },
  },
  {
    names: ['timezone'],
    run: async ({ ctx, args, deps }) => {
      if (!args)
        return [text(`Your timezone is ${ctx.user.timezone}. Change it with e.g. /timezone Asia/Dubai`)];
      const { timezone } = await deps.settings.setTimezone(ctx.user, args);
      return [text(`🕒 Timezone set to ${timezone}.`)];
    },
  },
  {
    names: ['name'],
    run: async ({ ctx, args, deps }) => {
      const updated = await deps.settings.setName(ctx.user, args);
      return [text(`👋 I'll call you ${replies.displayName(updated.fullName)}.`)];
    },
  },
  {
    names: ['daily'],
    run: async ({ ctx, args, deps }) => {
      const u = ctx.user;
      if (OFF.test(args)) {
        await deps.settings.setPreference(u.id, { dailySummaryEnabled: false });
        return [text('Daily summary turned off.')];
      }
      const time = args && !ON.test(args) ? parseClock(args) : '21:00';
      if (!time) return [text('Use a time like /daily 21:00 or /daily 9pm, or /daily off.')];
      await deps.settings.setPreference(u.id, { dailySummaryEnabled: true, dailySummaryTime: time });
      return [text(`📬 I'll send your daily summary at ${time} (${u.timezone}).`)];
    },
  },
  {
    // Hourly "anything to log?" nudge: /hourly on | off | 9-21 | 9am-9pm
    names: ['hourly'],
    run: async ({ ctx, args, deps }) => {
      const u = ctx.user;
      const p = await deps.settings.preferences(u.id);
      if (!args)
        return [
          text(
            `Hourly reminder is ${p.hourlyReminderEnabled ? `on, ${hourRange(p)}` : 'off'}. Use /hourly on, /hourly off or set the hours with e.g. /hourly 9-21.`,
          ),
        ];
      if (OFF.test(args)) {
        await deps.settings.setPreference(u.id, { hourlyReminderEnabled: false });
        return [text('Hourly reminders turned off.')];
      }
      const range = ON.test(args) ? null : parseHourRange(args);
      if (!ON.test(args) && !range)
        return [text('Use /hourly on, /hourly off, or hours like /hourly 9-21 or /hourly 9am-9pm.')];
      const [start, end] = range ?? [p.hourlyReminderStartHour, p.hourlyReminderEndHour];
      const updated = await deps.settings.setPreference(u.id, {
        hourlyReminderEnabled: true,
        hourlyReminderStartHour: start,
        hourlyReminderEndHour: end,
      });
      return [
        text(
          `⏰ Hourly reminders on, ${hourRange(updated)} (${u.timezone}). I'll skip an hour when you've already messaged me in it, and stay quiet if you haven't chatted with me for 24 hours.`,
        ),
      ];
    },
  },
  {
    names: ['monthly', 'alerts', 'reminders'],
    run: async ({ ctx, name, args, deps }) => {
      const enable = ON.test(args);
      if (!enable && !OFF.test(args)) return [text(`Use /${name} on or /${name} off.`)];
      const toggle = TOGGLES[name as Toggle];
      await deps.settings.setPreference(ctx.user.id, { [toggle.key]: enable });
      return [text(`${toggle.label} turned ${onOff(enable)}.`)];
    },
  },
];
