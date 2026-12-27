import { text } from '../conversation/deps.js';
import * as replies from '../conversation/replies.js';
import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';
import type { CommandInvocation, CommandSpec } from './command.types.js';

/** List-row ids look like "menu:hourly"; ConversationService routes them to CommandRouter.selectMenu. */
export const MENU_PREFIX = 'menu:';

type Prefs = Awaited<ReturnType<CommandInvocation['deps']['settings']['preferences']>>;
/** Runs another slash command (so a menu tap behaves exactly like typing it). */
export type Dispatch = (name: string, args: string) => Promise<OutboundMessage[]>;

const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;
const onOff = (on: boolean) => (on ? 'On' : 'Off');

/** A notification switch: how it reads, whether it is on, and the command that changes it. */
interface Toggle {
  key: string;
  title: string;
  command: string;
  isOn: (p: Prefs) => boolean;
  detail: (p: Prefs) => string;
  /** How to fine-tune it, shown after the tap. */
  hint?: string;
}

const TOGGLES: Toggle[] = [
  {
    key: 'daily',
    title: 'Daily summary',
    command: 'daily',
    isOn: (p) => p.dailySummaryEnabled,
    detail: (p) => (p.dailySummaryEnabled ? `On at ${p.dailySummaryTime}` : 'Off'),
    hint: 'Change the time with e.g. /daily 20:30.',
  },
  {
    key: 'hourly',
    title: 'Hourly reminder',
    command: 'hourly',
    isOn: (p) => p.hourlyReminderEnabled,
    detail: (p) =>
      p.hourlyReminderEnabled ? `On, ${hh(p.hourlyReminderStartHour)}-${hh(p.hourlyReminderEndHour)}` : 'Off',
    hint: 'Change the hours with e.g. /hourly 9-21.',
  },
  {
    key: 'monthly',
    title: 'Monthly summary',
    command: 'monthly',
    isOn: (p) => p.monthlySummaryEnabled,
    detail: (p) => onOff(p.monthlySummaryEnabled),
  },
  {
    key: 'alerts',
    title: 'Budget alerts',
    command: 'alerts',
    isOn: (p) => p.budgetAlertsEnabled,
    detail: (p) => onOff(p.budgetAlertsEnabled),
  },
  {
    key: 'reminders',
    title: 'Recurring reminders',
    command: 'reminders',
    isOn: (p) => p.recurringRemindersEnabled,
    detail: (p) => onOff(p.recurringRemindersEnabled),
  },
];

/** Settings that need a value: the tap explains how to set it. */
const INFO_CHOICES: Record<string, (c: CommandInvocation) => string> = {
  name: ({ ctx }) =>
    `👤 ${replies.displayName(ctx.user.fullName) ? `I call you ${replies.displayName(ctx.user.fullName)}.` : "You haven't set a name."} To change it, send /name followed by your name, e.g. /name Asha.`,
  currency: ({ ctx }) =>
    `💱 Your currency is ${ctx.user.currency}. To change it, send /currency with a 3-letter code, e.g. /currency USD. Existing transactions keep their currency.`,
  timezone: ({ ctx }) =>
    `🕒 Your timezone is ${ctx.user.timezone}. It decides "today", summaries and reminder times. To change it, send e.g. /timezone Asia/Dubai.`,
  money: () =>
    [
      '🏦 *Accounts & categories*',
      '',
      '/accounts - balances of your accounts',
      '/addaccount bank HDFC 25000 - add an account with its balance',
      '/categories - spending by category',
      '/addcategory Pets - add your own category (add "income" for an income one)',
      '/budget - budgets · /goals - savings goals · /recurring - scheduled payments',
    ].join('\n'),
  data: () =>
    [
      '🔒 *Your data*',
      '',
      '/export - download everything as a file',
      '/delete - erase your account (7-day grace period)',
      '/privacy - what I store and for how long',
    ].join('\n'),
};

function menuBody(c: CommandInvocation, p: Prefs): string {
  const u = c.ctx.user;
  return [
    '⚙️ *Menu*',
    '',
    '*Notifications*',
    ...TOGGLES.map((t) => `• ${t.title}: ${t.detail(p).toLowerCase()}`),
    '',
    `*Profile:* ${replies.displayName(u.fullName) ?? 'no name set'} · ${u.currency} · ${u.timezone}`,
    '',
    'Tap *Change a setting* to switch a notification on or off, or to see how to change the rest. /help shows everything I can do.',
  ].join('\n');
}

async function showMenu(c: CommandInvocation): Promise<OutboundMessage[]> {
  const u = c.ctx.user;
  const p = await c.deps.settings.preferences(u.id);
  return [
    {
      kind: 'list',
      body: menuBody(c, p),
      buttonLabel: 'Change a setting',
      sections: [
        {
          title: 'Notifications',
          rows: TOGGLES.map((t) => ({
            id: `${MENU_PREFIX}${t.key}`,
            title: t.title,
            description: `${t.detail(p)} · tap to turn ${t.isOn(p) ? 'off' : 'on'}`,
          })),
        },
        {
          title: 'Profile',
          rows: [
            {
              id: `${MENU_PREFIX}name`,
              title: 'Name',
              description: replies.displayName(u.fullName) ?? 'Not set',
            },
            { id: `${MENU_PREFIX}currency`, title: 'Currency', description: u.currency },
            { id: `${MENU_PREFIX}timezone`, title: 'Timezone', description: u.timezone },
          ],
        },
        {
          title: 'More',
          rows: [
            {
              id: `${MENU_PREFIX}money`,
              title: 'Accounts & categories',
              description: 'Accounts, categories, budgets',
            },
            { id: `${MENU_PREFIX}data`, title: 'Your data', description: 'Export or delete your data' },
          ],
        },
      ],
    },
  ];
}

/** A tapped menu row: flips a notification switch, or explains how to change a setting. */
export async function selectMenu(
  c: CommandInvocation,
  key: string,
  dispatch: Dispatch,
): Promise<OutboundMessage[]> {
  const toggle = TOGGLES.find((t) => t.key === key);
  if (toggle) {
    const p = await c.deps.settings.preferences(c.ctx.user.id);
    const turnOn = !toggle.isOn(p);
    const out = await dispatch(toggle.command, turnOn ? 'on' : 'off');
    const note = [turnOn ? toggle.hint : undefined, 'Send /menu to change something else.']
      .filter(Boolean)
      .join(' ');
    const last = out.at(-1);
    return last?.kind === 'text'
      ? [...out.slice(0, -1), text(`${last.body}\n\n${note}`)]
      : [...out, text(note)];
  }
  const info = INFO_CHOICES[key];
  return [info ? text(info(c)) : replies.expiredButton()];
}

export const menuCommands: CommandSpec[] = [{ names: ['menu'], run: showMenu }];
