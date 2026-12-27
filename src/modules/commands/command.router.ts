import { AppError } from '../../shared/errors/app-error.js';
import { parsePeriod } from '../../shared/utils/date-phrases.js';
import { formatDate } from '../../shared/utils/dates.js';
import { formatMoney, toAmountString } from '../../shared/utils/money.js';
import { parseAccountType } from '../accounts/account.service.js';
import { emptyInterpretation } from '../ai/ai.contract.js';
import { buttons, text, type ConversationDeps, type Ctx } from '../conversation/deps.js';
import * as fmt from '../conversation/formatters.js';
import type { IntentHandlers } from '../conversation/intent-handlers.js';
import * as replies from '../conversation/replies.js';
import { parseClock } from '../settings/settings.service.js';
import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';

export interface ParsedCommand {
  name: string;
  args: string;
}

export function parseCommand(input: string): ParsedCommand | null {
  const m = /^\/([a-z]+)\b\s*(.*)$/is.exec(input.trim());
  if (!m?.[1]) return null;
  return { name: m[1].toLowerCase(), args: (m[2] ?? '').trim() };
}

const ON = /^(on|yes|enable|start)$/i;
const OFF = /^(off|no|disable|stop)$/i;

/**
 * Slash commands: deterministic shortcuts that never go through the AI layer.
 */
export class CommandRouter {
  constructor(
    private readonly d: ConversationDeps,
    private readonly h: IntentHandlers,
  ) {}

  async handle(ctx: Ctx, cmd: ParsedCommand): Promise<OutboundMessage[]> {
    try {
      return await this.dispatch(ctx, cmd);
    } catch (err) {
      // Validation / conflict errors carry user-safe messages.
      if (err instanceof AppError && err.expose) return [text(err.message)];
      throw err;
    }
  }

  private period(ctx: Ctx, phrase: string) {
    const r = parsePeriod(phrase, ctx.today);
    if (!r.ok) throw new Error(`bad built-in period ${phrase}`);
    return r.period;
  }

  private async dispatch(ctx: Ctx, cmd: ParsedCommand): Promise<OutboundMessage[]> {
    const { d, h } = this;
    const u = ctx.user;
    const summaryFor = async (phrase: string, type: 'INCOME' | 'EXPENSE' | 'ALL' = 'ALL') => {
      const p = this.period(ctx, phrase);
      const { summary } = await d.finance.summary(u.id, u.currency, p.start, p.end, ctx.today);
      return [
        text(
          fmt.summary(summary, phrase === 'today' ? `today (${formatDate(ctx.today)})` : p.label, { type }),
        ),
      ];
    };

    switch (cmd.name) {
      case 'help':
      case 'start':
      case 'menu':
        return h.help();
      case 'privacy': {
        const details = replies.privacyDetails();
        return [
          text(
            ('body' in details ? details.body : '').replace(/\n\nTap \*I agree\* to continue\.$/, '') +
              '\n\nCommands: /export (download all your data) · /delete (erase your account)',
          ),
        ];
      }

      // ---- summaries
      case 'balance':
        return h.balance(ctx);
      case 'today':
        return summaryFor('today');
      case 'week':
        return summaryFor('this week');
      case 'month':
        return summaryFor('this month');
      case 'income':
        return summaryFor(cmd.args || 'this month', 'INCOME');
      case 'expenses':
      case 'expense':
        return summaryFor(cmd.args || 'this month', 'EXPENSE');
      case 'categories': {
        const p = this.period(ctx, cmd.args && parsePeriod(cmd.args, ctx.today).ok ? cmd.args : 'this month');
        const { summary } = await d.finance.summary(u.id, u.currency, p.start, p.end, ctx.today);
        const all = await d.categories.list(u.id);
        const custom = all.filter((c) => !c.isSystem).map((c) => c.name);
        return [
          text(
            `${fmt.categories(summary, p.label)}${custom.length ? `\n\nYour custom categories: ${custom.join(', ')}` : ''}\n\nAdd your own: /addcategory Pets`,
          ),
        ];
      }
      case 'history': {
        const n = Math.min(Math.max(Number(cmd.args) || 10, 1), 30);
        return [
          text(
            fmt.history(await d.transactions.recent(u.id, { limit: n }), `Last ${n} transactions`, ctx.today),
          ),
        ];
      }
      case 'undo': {
        const ai = emptyInterpretation('DELETE_TRANSACTION');
        ai.update.target = 'LAST';
        return h.deleteTransaction(ctx, ai, 'undo');
      }

      // ---- budgets / goals / recurring
      case 'budget':
      case 'budgets':
        return h.budgetStatus(ctx);
      case 'removebudget': {
        const name = cmd.args.trim();
        const cat =
          name && !/^overall$/i.test(name) ? await d.categories.resolve(u.id, name, 'EXPENSE') : null;
        if (name && !/^overall$/i.test(name) && !cat) return [text(`I don't have a "${name}" category.`)];
        const removed = await d.budgets.remove(u.id, cat?.id ?? null, ctx.today);
        return [
          text(
            removed
              ? `🗑️ ${cat ? cat.name : 'Overall'} budget removed.`
              : `You don't have a ${cat ? cat.name : 'overall'} budget.`,
          ),
        ];
      }
      case 'goals':
        return h.goalsList(ctx);
      case 'recurring':
      case 'subscriptions':
        return h.recurringList(ctx);
      case 'pause':
      case 'resume':
      case 'stop': {
        if (!cmd.args) return [text(`Which one? Type /recurring, then e.g. /${cmd.name} 1`)];
        const r = await d.recurring.find(u.id, cmd.args);
        if (!r) return [text(`I couldn't find "${cmd.args}". Type /recurring to see the list.`)];
        const status = cmd.name === 'pause' ? 'PAUSED' : cmd.name === 'resume' ? 'ACTIVE' : 'CANCELLED';
        await d.recurring.setStatus(u.id, r.id, status, ctx.today);
        return [
          text(
            `${cmd.name === 'pause' ? '⏸ Paused' : cmd.name === 'resume' ? '▶️ Resumed' : '🛑 Stopped'}: ${r.description}.`,
          ),
        ];
      }

      // ---- reports
      case 'report':
      case 'pdf': {
        const phrase = cmd.args || 'this month';
        const ai = emptyInterpretation('GET_REPORT');
        ai.period.text = phrase;
        ai.report.format = cmd.name === 'pdf' || /\bpdf\b/i.test(phrase) ? 'PDF' : 'XLSX';
        ai.report.scope = 'FULL';
        return h.report(ctx, ai, phrase);
      }
      case 'reports': {
        const list = await d.reports.history(u.id);
        if (list.length === 0) return [text('No reports generated yet. Try /report')];
        const lines = ['📁 *Recent reports*', ''];
        list.forEach((r, i) =>
          lines.push(
            `${i + 1}. ${r.fileName} · ${r.status.toLowerCase()} · ${formatDate(r.createdAt.toISOString().slice(0, 10))}`,
          ),
        );
        lines.push('', 'Resend one with /resend 1 (regenerated if your data changed).');
        return [text(lines.join('\n'))];
      }
      case 'resend': {
        const list = await d.reports.history(u.id);
        const r = list[(Number(cmd.args) || 1) - 1];
        if (!r) return [text('Which report? Type /reports to see the list.')];
        if (!d.reports.available) return [text('Report generation is temporarily unavailable.')];
        await d.reports.resend(u, r.id);
        return [text(`⏳ Preparing ${r.fileName} again…`)];
      }

      // ---- accounts & categories
      case 'accounts': {
        const accounts = await d.accounts.list(u.id);
        if (accounts.length === 0)
          return [
            text(
              'No accounts yet. Add one with its current balance:\n/addaccount bank HDFC 25000\n/addaccount cash Wallet 1500\nTypes: cash, bank, savings, credit, wallet',
            ),
          ];
        return h.balance(ctx);
      }
      case 'addaccount': {
        const m = /^(\w+)\s+(.+?)(?:\s+(-?[\d,]+(?:\.\d{1,2})?))?$/.exec(cmd.args);
        const type = m ? parseAccountType(m[1]!) : null;
        if (!m || !type)
          return [
            text(
              'Usage: /addaccount <type> <name> [current balance]\nExample: /addaccount bank HDFC 25000\nTypes: cash, bank, savings, credit, wallet',
            ),
          ];
        const opening = m[3] ? toAmountString(m[3].replace(/,/g, '')) : undefined;
        const a = await d.accounts.create(u.id, {
          name: m[2]!,
          type,
          currency: u.currency,
          ...(opening !== undefined && { openingBalance: opening, openingBalanceDate: ctx.today }),
        });
        return [
          text(
            `🏦 Account added: *${a.name}* (${type.toLowerCase().replace('_', ' ')})${opening ? ` with balance ${formatMoney(opening, u.currency)} as of today` : " (no opening balance, so I can't show its balance)"}.`,
          ),
        ];
      }
      case 'addcategory': {
        const income = /\s+income$/i.test(cmd.args);
        const name = cmd.args.replace(/\s+(income|expense)$/i, '').trim();
        if (!name)
          return [text('Usage: /addcategory Pets  (add "income" at the end for an income category)')];
        const c = await d.categories.create(u.id, name, income ? 'INCOME' : 'EXPENSE');
        return [text(`🏷️ Added ${income ? 'income' : 'expense'} category *${c.name}*.`)];
      }

      // ---- settings
      case 'settings': {
        const p = await d.settings.preferences(u.id);
        return [
          text(
            [
              '⚙️ *Your settings*',
              '',
              `Name: ${u.fullName ?? '-'} (/name)`,
              `Currency: ${u.currency} (/currency INR)`,
              `Timezone: ${u.timezone} (/timezone Asia/Kolkata)`,
              `Daily summary: ${p.dailySummaryEnabled ? `on at ${p.dailySummaryTime}` : 'off'} (/daily 21:00 or /daily off)`,
              `Monthly summary: ${p.monthlySummaryEnabled ? 'on' : 'off'} (/monthly on|off)`,
              `Budget alerts: ${p.budgetAlertsEnabled ? 'on' : 'off'} (/alerts on|off)`,
              `Recurring reminders: ${p.recurringRemindersEnabled ? 'on' : 'off'} (/reminders on|off)`,
            ].join('\n'),
          ),
        ];
      }
      case 'currency': {
        if (!cmd.args) return [text(`Your currency is ${u.currency}. Change it with e.g. /currency USD`)];
        const updated = await d.settings.setCurrency(u, cmd.args);
        return [
          text(
            `💱 Currency set to ${updated.currency}. Existing transactions keep their original currency; totals only include ${updated.currency} amounts.`,
          ),
        ];
      }
      case 'timezone': {
        if (!cmd.args)
          return [text(`Your timezone is ${u.timezone}. Change it with e.g. /timezone Asia/Dubai`)];
        const updated = await d.settings.setTimezone(u, cmd.args);
        return [text(`🕒 Timezone set to ${updated.timezone}.`)];
      }
      case 'name': {
        const updated = await d.settings.setName(u, cmd.args);
        return [text(`👋 I'll call you ${replies.displayName(updated.fullName)}.`)];
      }
      case 'daily': {
        if (OFF.test(cmd.args)) {
          await d.settings.setPreference(u.id, { dailySummaryEnabled: false });
          return [text('Daily summary turned off.')];
        }
        const time = cmd.args && !ON.test(cmd.args) ? parseClock(cmd.args) : '21:00';
        if (!time) return [text('Use a time like /daily 21:00 or /daily 9pm, or /daily off.')];
        await d.settings.setPreference(u.id, { dailySummaryEnabled: true, dailySummaryTime: time });
        return [text(`📬 I'll send your daily summary at ${time} (${u.timezone}).`)];
      }
      case 'monthly':
      case 'alerts':
      case 'reminders': {
        const key =
          cmd.name === 'monthly'
            ? 'monthlySummaryEnabled'
            : cmd.name === 'alerts'
              ? 'budgetAlertsEnabled'
              : 'recurringRemindersEnabled';
        if (!ON.test(cmd.args) && !OFF.test(cmd.args))
          return [text(`Use /${cmd.name} on or /${cmd.name} off.`)];
        await d.settings.setPreference(u.id, { [key]: ON.test(cmd.args) });
        return [
          text(
            `${cmd.name === 'monthly' ? 'Monthly summary' : cmd.name === 'alerts' ? 'Budget alerts' : 'Recurring reminders'} turned ${ON.test(cmd.args) ? 'on' : 'off'}.`,
          ),
        ];
      }

      // ---- privacy
      case 'export': {
        const data = await d.privacy.exportData(u);
        const { mediaId } = await d.provider.uploadMedia(data, 'text/plain', 'MoneyMate_Data_Export.json');
        const out: OutboundMessage[] = [
          {
            kind: 'document',
            mediaId,
            filename: 'MoneyMate_Data_Export.json',
            caption: '📦 Your complete MoneyMate data export (JSON). Keep it somewhere safe.',
          },
        ];
        if (d.reports.available) {
          const first = await d.db.transaction.findFirst({
            where: { userId: u.id, deletedAt: null },
            orderBy: { transactionDate: 'asc' },
            select: { transactionDate: true },
          });
          if (first) {
            await d.reports.request(u, {
              type: 'CUSTOM',
              scope: 'FULL',
              format: 'XLSX',
              start: first.transactionDate.toISOString().slice(0, 10),
              end: ctx.today,
              categoryId: null,
              categoryName: null,
            });
            out.push(text('I am also preparing an Excel workbook of your full history.'));
          }
        }
        return out;
      }
      case 'delete': {
        const st = await d.state.set(u.id, 'DELETE_ACCOUNT', { type: 'delete_account' });
        return [
          buttons(
            '⚠️ *Delete your MoneyMate account?*\n\nAll your transactions, budgets, goals, reports and messages will be permanently erased after a 7-day grace period. You can export your data first with /export.',
            [
              { id: `cs:${st.id}:yes`, title: '🗑️ Delete everything' },
              { id: `cs:${st.id}:no`, title: 'Keep my account' },
            ],
          ),
        ];
      }
      case 'canceldelete': {
        const ok = await d.privacy.cancelDeletion(u);
        return [
          text(
            ok
              ? '✅ Deletion cancelled. Your account and data are safe.'
              : "Your account isn't scheduled for deletion.",
          ),
        ];
      }
      default:
        return [replies.unknownCommand(`/${cmd.name}`)];
    }
  }
}
