import { parsePeriod } from '../../shared/utils/date-phrases.js';
import { formatDate } from '../../shared/utils/dates.js';
import { emptyInterpretation } from '../ai/ai.contract.js';
import { text } from '../conversation/deps.js';
import * as fmt from '../conversation/formatters.js';
import * as replies from '../conversation/replies.js';
import { builtInPeriod, type CommandInvocation, type CommandSpec } from './command.types.js';

type Flow = 'INCOME' | 'EXPENSE' | 'ALL';

async function summaryFor({ ctx, deps }: CommandInvocation, phrase: string, type: Flow = 'ALL') {
  const u = ctx.user;
  const p = builtInPeriod(ctx, phrase);
  const { summary } = await deps.finance.summary(u.id, u.currency, p.start, p.end, ctx.today);
  const label = phrase === 'today' ? `today (${formatDate(ctx.today)})` : p.label;
  return [text(fmt.summary(summary, label, { type }))];
}

/** Help, privacy notice, summaries, history and undo. */
export const summaryCommands: CommandSpec[] = [
  { names: ['help', 'start', 'menu'], run: ({ intents }) => intents.help() },
  {
    names: ['privacy'],
    run: () => {
      const details = replies.privacyDetails();
      const body = ('body' in details ? details.body : '').replace(/\n\nTap \*I agree\* to continue\.$/, '');
      return [text(`${body}\n\nCommands: /export (download all your data) · /delete (erase your account)`)];
    },
  },
  { names: ['balance'], run: ({ ctx, intents }) => intents.balance(ctx) },
  { names: ['today'], run: (c) => summaryFor(c, 'today') },
  { names: ['week'], run: (c) => summaryFor(c, 'this week') },
  { names: ['month'], run: (c) => summaryFor(c, 'this month') },
  { names: ['income'], run: (c) => summaryFor(c, c.args || 'this month', 'INCOME') },
  { names: ['expenses', 'expense'], run: (c) => summaryFor(c, c.args || 'this month', 'EXPENSE') },
  {
    names: ['categories'],
    run: async ({ ctx, args, deps }) => {
      const u = ctx.user;
      const phrase = args && parsePeriod(args, ctx.today).ok ? args : 'this month';
      const p = builtInPeriod(ctx, phrase);
      const { summary } = await deps.finance.summary(u.id, u.currency, p.start, p.end, ctx.today);
      const custom = (await deps.categories.list(u.id)).filter((c) => !c.isSystem).map((c) => c.name);
      const customLine = custom.length ? `\n\nYour custom categories: ${custom.join(', ')}` : '';
      return [text(`${fmt.categories(summary, p.label)}${customLine}\n\nAdd your own: /addcategory Pets`)];
    },
  },
  {
    names: ['history'],
    run: async ({ ctx, args, deps }) => {
      const n = Math.min(Math.max(Number(args) || 10, 1), 30);
      const rows = await deps.transactions.recent(ctx.user.id, { limit: n });
      return [text(fmt.history(rows, `Last ${n} transactions`, ctx.today))];
    },
  },
  {
    names: ['undo'],
    run: ({ ctx, intents }) => {
      const ai = emptyInterpretation('DELETE_TRANSACTION');
      ai.update.target = 'LAST';
      return intents.deleteTransaction(ctx, ai, 'undo');
    },
  },
];
