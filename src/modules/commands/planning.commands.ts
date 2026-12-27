import { text } from '../conversation/deps.js';
import type { CommandSpec } from './command.types.js';

const OVERALL = /^overall$/i;

/** What /pause, /resume and /stop do to a recurring transaction. */
const RECURRING_ACTIONS = {
  pause: { status: 'PAUSED', done: '⏸ Paused' },
  resume: { status: 'ACTIVE', done: '▶️ Resumed' },
  stop: { status: 'CANCELLED', done: '🛑 Stopped' },
} as const;
type RecurringAction = keyof typeof RECURRING_ACTIONS;

/** Budgets, savings goals and recurring transactions. */
export const planningCommands: CommandSpec[] = [
  { names: ['budget', 'budgets'], run: ({ ctx, intents }) => intents.budgetStatus(ctx) },
  {
    names: ['removebudget'],
    run: async ({ ctx, args, deps }) => {
      const u = ctx.user;
      const name = args.trim();
      const wantsCategory = Boolean(name) && !OVERALL.test(name);
      const cat = wantsCategory ? await deps.categories.resolve(u.id, name, 'EXPENSE') : null;
      if (wantsCategory && !cat) return [text(`I don't have a "${name}" category.`)];
      const removed = await deps.budgets.remove(u.id, cat?.id ?? null, ctx.today);
      return [
        text(
          removed
            ? `🗑️ ${cat ? cat.name : 'Overall'} budget removed.`
            : `You don't have ${cat ? `a ${cat.name}` : 'an overall'} budget.`,
        ),
      ];
    },
  },
  { names: ['goals'], run: ({ ctx, intents }) => intents.goalsList(ctx) },
  { names: ['recurring', 'subscriptions'], run: ({ ctx, intents }) => intents.recurringList(ctx) },
  {
    names: ['pause', 'resume', 'stop'],
    run: async ({ ctx, name, args, deps }) => {
      if (!args) return [text(`Which one? Type /recurring, then e.g. /${name} 1`)];
      const r = await deps.recurring.find(ctx.user.id, args);
      if (!r) return [text(`I couldn't find "${args}". Type /recurring to see the list.`)];
      const action = RECURRING_ACTIONS[name as RecurringAction];
      await deps.recurring.setStatus(ctx.user.id, r.id, action.status, ctx.today);
      return [text(`${action.done}: ${r.description}.`)];
    },
  },
];
