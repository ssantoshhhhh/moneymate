import { text } from '../conversation/deps.js';
import * as replies from '../conversation/replies.js';
import { parseClock } from '../settings/settings.service.js';
import { OFF, ON, type CommandSpec } from './command.types.js';

/** On/off notification switches: command -> preference flag + label. */
const TOGGLES = {
  monthly: { key: 'monthlySummaryEnabled', label: 'Monthly summary' },
  alerts: { key: 'budgetAlertsEnabled', label: 'Budget alerts' },
  reminders: { key: 'recurringRemindersEnabled', label: 'Recurring reminders' },
} as const;
type Toggle = keyof typeof TOGGLES;

const onOff = (enabled: boolean) => (enabled ? 'on' : 'off');

/** Profile and notification preferences. */
export const settingsCommands: CommandSpec[] = [
  {
    names: ['settings'],
    run: async ({ ctx, deps }) => {
      const u = ctx.user;
      const p = await deps.settings.preferences(u.id);
      const daily = p.dailySummaryEnabled ? `on at ${p.dailySummaryTime}` : 'off';
      return [
        text(
          [
            '⚙️ *Your settings*',
            '',
            `Name: ${u.fullName ?? '-'} (/name)`,
            `Currency: ${u.currency} (/currency INR)`,
            `Timezone: ${u.timezone} (/timezone Asia/Kolkata)`,
            `Daily summary: ${daily} (/daily 21:00 or /daily off)`,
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
