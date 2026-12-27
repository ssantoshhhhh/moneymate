import { isAmountInText } from '../../shared/utils/amounts.js';
import { findDateInText, parsePeriod, type Period } from '../../shared/utils/date-phrases.js';
import {
  addMonths,
  diffDays,
  endOfMonth,
  formatDate,
  isValidYmd,
  monthLabel,
  startOfMonth,
  type Ymd,
} from '../../shared/utils/dates.js';
import { formatMoney, formatPercent, money, toAmountString } from '../../shared/utils/money.js';
import type { AiInterpretation } from '../ai/ai.contract.js';
import { progressOf } from '../goals/goal.service.js';
import { MAX_REPORT_DAYS } from '../reports/report.service.js';
import { describeSchedule, firstOccurrence } from '../recurring/schedule.js';
import type { TransactionView } from '../transactions/transaction.service.js';
import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';
import { buttons, text, type ConversationDeps, type Ctx } from './deps.js';
import * as fmt from './formatters.js';
import * as replies from './replies.js';

export const DEFAULT_PERIOD_TEXT = 'this month';

function resolvePeriod(
  ai: AiInterpretation,
  rawText: string,
  today: Ymd,
  fallback: string | null,
): Period | 'invalid' | null {
  const fromText = parsePeriod(ai.period.text ?? rawText, today);
  if (fromText.ok) return fromText.period;
  if (fromText.reason === 'invalid') return 'invalid';
  const s = ai.period.start_date;
  const e = ai.period.end_date;
  if (s && e && isValidYmd(s) && isValidYmd(e) && s <= e) {
    return { start: s, end: e, kind: 'CUSTOM', label: `${formatDate(s)} to ${formatDate(e)}` };
  }
  if (fallback) {
    const d = parsePeriod(fallback, today);
    return d.ok ? d.period : null;
  }
  return null;
}

/** Undo button attached to every recording. */
function undoButton(originMessageId: string): { id: string; title: string }[] {
  return [{ id: `tx:undo:${originMessageId}`, title: '↩️ Undo' }];
}

/**
 * One handler per intent. Every handler returns replies; none of them trust
 * AI-provided numbers without re-checking them against the user's text.
 */
export class IntentHandlers {
  constructor(private readonly d: ConversationDeps) {}

  // ---------------------------------------------------------------- transactions

  async recordTransactions(
    ctx: Ctx,
    ai: AiInterpretation,
    sourceText: string,
    source: 'TEXT' | 'VOICE',
  ): Promise<OutboundMessage[]> {
    const plan = await this.d.guards.plan(ai, {
      userId: ctx.user.id,
      today: ctx.today,
      currency: ctx.user.currency,
      sourceText,
      source,
    });
    if (plan.kind === 'clarify') {
      await this.d.state.set(ctx.user.id, 'CREATE_TRANSACTION', {
        type: 'clarify',
        source,
        text: sourceText,
        question: plan.question,
        intent: 'CREATE_TRANSACTION',
      });
      return [text(plan.question)];
    }
    if (plan.confirm.length > 0) {
      const st = await this.d.state.set(ctx.user.id, 'CREATE_TRANSACTION', {
        type: 'create_tx',
        source,
        drafts: plan.drafts,
        reasons: [...plan.confirm, ...plan.notes.map((n) => `note:${n}`)],
        originMessageId: ctx.message.id,
      });
      return [
        buttons(fmt.confirmTransactions(plan.drafts, plan.confirm, ctx.today), [
          { id: `cs:${st.id}:yes`, title: '✅ Yes, record' },
          { id: `cs:${st.id}:no`, title: '❌ Cancel' },
        ]),
      ];
    }
    return this.commitDrafts(ctx, plan.drafts, plan.notes, source, ctx.message.id);
  }

  async commitDrafts(
    ctx: Ctx,
    drafts: Parameters<ConversationDeps['transactions']['createMany']>[1],
    notes: string[],
    source: 'TEXT' | 'VOICE' | 'RECEIPT',
    originMessageId: string,
  ): Promise<OutboundMessage[]> {
    const views = await this.d.transactions.createMany(
      { userId: ctx.user.id, timezone: ctx.user.timezone, source, sourceMessageId: originMessageId },
      drafts,
    );
    const out: OutboundMessage[] = [
      buttons(fmt.recorded(views, ctx.today, notes), undoButton(originMessageId)),
    ];
    out.push(...(await this.budgetAlerts(ctx, views)));
    return out;
  }

  async budgetAlerts(ctx: Ctx, views: TransactionView[]): Promise<OutboundMessage[]> {
    const relevant = views.filter(
      (v) => (v.type === 'EXPENSE' || v.type === 'REFUND') && v.date.slice(0, 7) === ctx.today.slice(0, 7),
    );
    if (relevant.length === 0) return [];
    const prefs = await this.d.settings.preferences(ctx.user.id);
    if (!prefs.budgetAlertsEnabled) return [];
    const categoryIds = await Promise.all(
      [...new Set(relevant.map((v) => v.category))].map(
        async (name) => (await this.d.categories.resolve(ctx.user.id, name, 'EXPENSE'))?.id ?? null,
      ),
    );
    const alerts = await this.d.budgets.newAlerts(ctx.user.id, ctx.user.currency, ctx.today, categoryIds);
    for (const a of alerts)
      for (const id of a.logIds) await this.d.notifications.complete(id, { status: 'SENT' });
    return alerts.map((a) => text(a.text));
  }

  async updateTransaction(ctx: Ctx, ai: AiInterpretation, sourceText: string): Promise<OutboundMessage[]> {
    const u = ai.update;
    const target = await this.findTarget(ctx, u.target, u.match_text);
    if (target === 'ambiguous')
      return [text('Which transaction should I change? For example: "change category of tea to Food".')];
    if (!target) return [text("I couldn't find that transaction. Type /history to see your recent ones.")];

    const changes: { amount?: string; categoryId?: string; date?: Ymd; description?: string } = {};
    const described: string[] = [];
    if (u.new_amount) {
      if (!isAmountInText(u.new_amount, sourceText))
        return [text('What should the new amount be? Please type the number.')];
      changes.amount = toAmountString(u.new_amount);
      described.push(`amount → ${formatMoney(changes.amount, target.currency)}`);
    }
    if (u.new_category && target.type !== 'TRANSFER') {
      const cat = await this.d.categories.resolve(
        ctx.user.id,
        u.new_category,
        target.type === 'INCOME' ? 'INCOME' : 'EXPENSE',
      );
      if (!cat)
        return [
          text(
            `I don't have a "${u.new_category}" category. Type /categories to see them, or /addcategory ${u.new_category}.`,
          ),
        ];
      changes.categoryId = cat.id;
      described.push(`category → ${cat.name}`);
    }
    if (u.new_date_text || u.new_date) {
      const resolved =
        (u.new_date_text && findDateInText(u.new_date_text, ctx.today)?.date) ??
        (u.new_date && isValidYmd(u.new_date) ? u.new_date : null);
      if (!resolved) return [text('Which date should it be? (e.g. "yesterday" or 25-12-2026)')];
      changes.date = resolved;
      described.push(`date → ${formatDate(resolved)}`);
    }
    if (u.new_description) {
      changes.description = u.new_description.slice(0, 120);
      described.push(`description → ${changes.description}`);
    }
    if (described.length === 0)
      return [
        text('What should I change: the amount, category or date? e.g. "change category to Groceries".'),
      ];

    const updated = await this.d.transactions.update(ctx.user.id, target.id, changes, ctx.message.id);
    return [
      text(
        `✏️ Updated ${formatMoney(updated.amount, updated.currency)} ${updated.description ?? updated.category ?? ''}: ${described.join(', ')}.`,
      ),
    ];
  }

  async deleteTransaction(ctx: Ctx, ai: AiInterpretation, rawText: string): Promise<OutboundMessage[]> {
    const isUndo = /^undo\b/i.test(rawText.trim());
    let group: TransactionView[];
    if (ai.update.target === 'MATCH' && ai.update.match_text) {
      const t = await this.d.transactions.findByText(ctx.user.id, ai.update.match_text);
      group = t ? [t] : [];
    } else group = await this.d.transactions.lastGroup(ctx.user.id);
    if (group.length === 0) return [text('There is nothing to delete.')];

    const summary = group
      .filter((v) => v.transferDirection !== 'IN')
      .map(
        (v) =>
          `${formatMoney(v.amount, v.currency)} ${v.description ?? v.category ?? v.type.toLowerCase()} (${formatDate(v.date)})`,
      )
      .join(', ');
    if (isUndo) {
      await this.d.transactions.softDelete(
        ctx.user.id,
        group.map((g) => g.id),
        ctx.message.id,
      );
      return [text(`↩️ Undone: removed ${summary}.`)];
    }
    const st = await this.d.state.set(ctx.user.id, 'DELETE_TRANSACTION', {
      type: 'delete_tx',
      ids: group.map((g) => g.id),
      summary,
    });
    return [
      buttons(`Delete ${summary}?`, [
        { id: `cs:${st.id}:yes`, title: '🗑️ Delete' },
        { id: `cs:${st.id}:no`, title: 'Keep it' },
      ]),
    ];
  }

  private async findTarget(
    ctx: Ctx,
    target: 'LAST' | 'MATCH' | null,
    match: string | null,
  ): Promise<TransactionView | 'ambiguous' | null> {
    if (target === 'MATCH' && match) return this.d.transactions.findByText(ctx.user.id, match);
    const group = (await this.d.transactions.lastGroup(ctx.user.id)).filter(
      (v) => v.transferDirection !== 'IN',
    );
    if (group.length > 1) return 'ambiguous';
    return group[0] ?? null;
  }

  // ---------------------------------------------------------------- queries

  async balance(ctx: Ctx): Promise<OutboundMessage[]> {
    return [
      text(
        fmt.balance(
          await this.d.finance.balances(ctx.user.id, ctx.user.currency, ctx.today),
          ctx.user.currency,
        ),
      ),
    ];
  }

  async summary(ctx: Ctx, ai: AiInterpretation, rawText: string): Promise<OutboundMessage[]> {
    const period = resolvePeriod(ai, rawText, ctx.today, DEFAULT_PERIOD_TEXT);
    if (period === 'invalid' || !period)
      return [
        text(
          'I couldn\'t understand that period. Try "this month", "last 30 days" or "01-11-2026 to 15-12-2026".',
        ),
      ];
    const kind = ai.filters.query_kind ?? 'TOTALS';
    const cur = ctx.user.currency;

    if (kind === 'COMPARE') {
      const c = await this.d.finance.comparePrevious(ctx.user.id, cur, period.start, period.end, ctx.today);
      return [text(fmt.comparison(c, period.label, monthishLabel(c.previous.start, c.previous.end)))];
    }
    const category = ai.filters.category
      ? ((await this.d.categories.resolve(ctx.user.id, ai.filters.category, 'EXPENSE')) ??
        (await this.d.categories.resolve(ctx.user.id, ai.filters.category, 'INCOME')))
      : null;
    const { summary } = await this.d.finance.summary(ctx.user.id, cur, period.start, period.end, ctx.today);
    if (kind === 'TOP_CATEGORY') return [text(fmt.topCategory(summary, period.label))];
    if (kind === 'SAVINGS') return [text(fmt.savingsAnswer(summary, period.label))];
    return [
      text(fmt.summary(summary, period.label, { type: ai.filters.type, category: category?.name ?? null })),
    ];
  }

  async transactionsList(ctx: Ctx, ai: AiInterpretation, rawText: string): Promise<OutboundMessage[]> {
    const explicit = parsePeriod(ai.period.text ?? rawText, ctx.today);
    if (ai.filters.query_kind === 'TOP_EXPENSE') {
      const period = explicit.ok
        ? explicit.period
        : (parsePeriod(DEFAULT_PERIOD_TEXT, ctx.today) as { ok: true; period: Period }).period;
      const { summary } = await this.d.finance.summary(
        ctx.user.id,
        ctx.user.currency,
        period.start,
        period.end,
        ctx.today,
      );
      const h = summary.highestExpense;
      return [
        text(
          h
            ? `💸 Your biggest expense in ${period.label}: *${formatMoney(h.amount, ctx.user.currency)}* - ${h.description ?? h.category ?? 'expense'} on ${formatDate(h.date)}.`
            : `No expenses recorded in ${period.label}.`,
        ),
      ];
    }
    const category = ai.filters.category
      ? ((await this.d.categories.resolve(ctx.user.id, ai.filters.category, 'EXPENSE')) ??
        (await this.d.categories.resolve(ctx.user.id, ai.filters.category, 'INCOME')))
      : null;
    const limit = Math.min(ai.filters.limit ?? 10, 30);
    const views = await this.d.transactions.recent(ctx.user.id, {
      limit,
      type: ai.filters.type === 'INCOME' || ai.filters.type === 'EXPENSE' ? ai.filters.type : null,
      categoryId: category?.id ?? null,
      ...(explicit.ok && { start: explicit.period.start, end: explicit.period.end }),
    });
    const title = `${explicit.ok ? explicit.period.label : `Last ${views.length}`} ${category ? `${category.name} ` : ''}transactions`;
    return [text(fmt.history(views, title, ctx.today))];
  }

  // ---------------------------------------------------------------- reports

  async report(ctx: Ctx, ai: AiInterpretation, rawText: string): Promise<OutboundMessage[]> {
    const parsed = parsePeriod(ai.period.text ?? rawText, ctx.today);
    let period: Period | null = parsed.ok ? parsed.period : null;
    if (!parsed.ok && parsed.reason === 'invalid')
      return [
        text(
          `${parsed.message ?? 'I could not understand those dates.'} Please use DD-MM-YYYY, e.g. "report from 01-11-2026 to 15-12-2026".`,
        ),
      ];
    if (
      !period &&
      ai.period.start_date &&
      ai.period.end_date &&
      isValidYmd(ai.period.start_date) &&
      isValidYmd(ai.period.end_date) &&
      ai.period.start_date <= ai.period.end_date
    ) {
      period = { start: ai.period.start_date, end: ai.period.end_date, kind: 'CUSTOM', label: '' };
    }
    if (!period) {
      const question =
        'Which period should the report cover? e.g. "December 2026", "last 30 days", "this year" or "01-11-2026 to 15-12-2026".';
      await this.d.state.set(ctx.user.id, 'GET_REPORT', {
        type: 'clarify',
        source: 'TEXT',
        text: rawText,
        question,
        intent: 'GET_REPORT',
      });
      return [text(question)];
    }
    if (period.start > ctx.today)
      return [text("That period hasn't started yet, so there's nothing to report.")];
    if (diffDays(period.start, period.end) + 1 > MAX_REPORT_DAYS)
      return [text('Reports can cover up to 3 years. Please choose a shorter period.')];
    if (!this.d.reports.available)
      return [text('Report generation is temporarily unavailable. Please try again later.')];

    let categoryId: string | null = null;
    let categoryName: string | null = null;
    let scope = ai.report.scope ?? 'FULL';
    if (scope === 'CATEGORY') {
      const cat = await this.d.categories.resolve(ctx.user.id, ai.filters.category, 'EXPENSE');
      if (!cat) scope = 'EXPENSE_ONLY';
      else {
        categoryId = cat.id;
        categoryName = cat.name;
      }
    }
    const format = ai.report.format ?? 'XLSX';
    const report = await this.d.reports.request(ctx.user, {
      type: period.kind,
      scope,
      format,
      start: period.start,
      end: period.end,
      categoryId,
      categoryName,
    });
    return [
      text(
        `⏳ Generating your report for ${formatDate(period.start)} to ${formatDate(period.end)} (${format === 'PDF' ? 'PDF' : 'Excel'})… I'll send *${report.fileName}* in a moment.`,
      ),
    ];
  }

  // ---------------------------------------------------------------- budgets

  async setBudget(ctx: Ctx, ai: AiInterpretation, sourceText: string): Promise<OutboundMessage[]> {
    const amt = ai.budget.amount;
    if (!amt || !isAmountInText(amt, sourceText) || money(amt).lte(0))
      return [text('What amount should the budget be? e.g. "Set my food budget to 5000".')];
    let categoryId: string | null = null;
    let label = 'overall monthly';
    if (ai.budget.category) {
      const cat = await this.d.categories.resolve(ctx.user.id, ai.budget.category, 'EXPENSE');
      if (!cat)
        return [
          text(`I don't have a "${ai.budget.category}" expense category. Type /categories to see them.`),
        ];
      categoryId = cat.id;
      label = `monthly ${cat.name}`;
    }
    await this.d.budgets.set(ctx.user.id, categoryId, toAmountString(amt), ctx.user.currency, ctx.today);
    const statuses = await this.d.budgets.status(ctx.user.id, ctx.user.currency, ctx.today);
    const s = statuses.find((x) => x.categoryId === categoryId);
    const out = [
      text(
        `🎯 Your ${label} budget has been set to ${formatMoney(amt, ctx.user.currency)}.${s ? `\nSo far in ${monthLabel(ctx.today)}: ${formatMoney(s.spent, ctx.user.currency)} spent (${formatPercent(s.utilisation)}).` : ''}\nI'll alert you at 50%, 80% and 100%.`,
      ),
    ];
    const alerts = await this.d.budgets.newAlerts(ctx.user.id, ctx.user.currency, ctx.today, [categoryId]);
    for (const a of alerts)
      for (const id of a.logIds) await this.d.notifications.complete(id, { status: 'SENT' });
    return [...out, ...alerts.map((a) => text(a.text))];
  }

  async budgetStatus(ctx: Ctx): Promise<OutboundMessage[]> {
    const statuses = await this.d.budgets.status(ctx.user.id, ctx.user.currency, ctx.today);
    return [text(fmt.budgets(statuses, monthLabel(ctx.today), ctx.user.currency))];
  }

  // ---------------------------------------------------------------- goals

  async createGoal(ctx: Ctx, ai: AiInterpretation, sourceText: string): Promise<OutboundMessage[]> {
    const g = ai.goal;
    if (!g.target_amount || !isAmountInText(g.target_amount, sourceText))
      return [text('How much do you want to save? e.g. "Save 10000 for a laptop".')];
    if (!g.name) {
      const question = 'What are you saving for? (e.g. "a laptop", "emergency fund")';
      await this.d.state.set(ctx.user.id, 'CREATE_SAVINGS_GOAL', {
        type: 'clarify',
        source: 'TEXT',
        text: sourceText,
        question,
        intent: 'CREATE_SAVINGS_GOAL',
      });
      return [text(question)];
    }
    let targetDate: Ymd | null = null;
    if (g.target_date && isValidYmd(g.target_date)) targetDate = g.target_date;
    if (targetDate && targetDate <= ctx.today)
      return [text('The target date should be in the future. When do you want to reach this goal?')];
    const goal = await this.d.goals.create(
      ctx.user.id,
      { name: g.name, target: toAmountString(g.target_amount), currency: ctx.user.currency, targetDate },
      ctx.today,
    );
    const p = progressOf(goal, ctx.today);
    return [
      text(
        `🎯 Goal created: *${goal.name}*\nTarget: ${formatMoney(p.target, ctx.user.currency)}${targetDate ? ` by ${formatDate(targetDate)}` : ''}${p.monthlyNeeded ? `\nThat's about ${formatMoney(p.monthlyNeeded.toDecimalPlaces(0), ctx.user.currency)} per month.` : ''}\n\nWhen you set money aside, tell me: "Add 2000 to my ${goal.name.toLowerCase()} goal". I only count money you tell me you've saved.`,
      ),
    ];
  }

  async contribute(ctx: Ctx, ai: AiInterpretation, sourceText: string): Promise<OutboundMessage[]> {
    const amt = ai.goal.contribution_amount;
    if (!amt || !isAmountInText(amt, sourceText)) return [text('How much did you add to the goal?')];
    const goal = await this.d.goals.resolve(ctx.user.id, ai.goal.name);
    if (goal === 'ambiguous') {
      const names = (await this.d.goals.list(ctx.user.id))
        .filter((x) => x.status === 'ACTIVE')
        .map((x) => x.name);
      return [
        text(
          `Which goal? ${names.join(', ')}. e.g. "Add ${toAmountString(amt).replace(/\.00$/, '')} to my ${names[0]?.toLowerCase()} goal".`,
        ),
      ];
    }
    if (!goal)
      return [
        text(
          ai.goal.name
            ? `I couldn't find a goal called "${ai.goal.name}". Type /goals to see yours.`
            : 'You have no active savings goals. Create one: "Save 10000 for a laptop".',
        ),
      ];
    const negative = /\b(withdr[ae]w|took out|remove|used)\b/i.test(sourceText);
    const { goal: updated, milestone } = await this.d.goals.contribute(
      ctx.user.id,
      goal.id,
      negative ? `-${toAmountString(amt)}` : toAmountString(amt),
      ctx.today,
      ctx.message.id,
    );
    const p = progressOf(updated, ctx.today);
    const lines = [
      `${negative ? '➖' : '➕'} ${formatMoney(amt, ctx.user.currency)} ${negative ? 'withdrawn from' : 'added to'} *${updated.name}*.`,
      `${fmt.progressBar(Number(p.progress.toDecimalPlaces(2).toString()))} ${formatPercent(p.progress)} · ${formatMoney(p.saved, ctx.user.currency)} of ${formatMoney(p.target, ctx.user.currency)}`,
    ];
    if (milestone === 100) lines.push('', `🎉 Congratulations! You've reached your ${updated.name} goal!`);
    else if (milestone) lines.push('', `🌟 Milestone: ${milestone}% of the way there. Keep going!`);
    else if (p.remaining.gt(0)) lines.push(`${formatMoney(p.remaining, ctx.user.currency)} to go.`);
    return [text(lines.join('\n'))];
  }

  async goalsList(ctx: Ctx): Promise<OutboundMessage[]> {
    const list = await this.d.goals.list(ctx.user.id);
    return [
      text(
        fmt.goals(
          list.map((g) => progressOf(g, ctx.today)),
          ctx.user.currency,
        ),
      ),
    ];
  }

  // ---------------------------------------------------------------- recurring

  async createRecurring(ctx: Ctx, ai: AiInterpretation, sourceText: string): Promise<OutboundMessage[]> {
    const r = ai.recurring;
    if (!r.amount || !isAmountInText(r.amount, sourceText))
      return [text('How much is the recurring payment?')];
    if (!r.frequency) return [text('How often does it repeat: daily, weekly or monthly?')];
    const type = r.type ?? 'EXPENSE';
    const cat =
      (await this.d.categories.resolve(ctx.user.id, r.category, type)) ??
      (await this.d.categories.other(type));
    const anchorDay =
      r.frequency === 'MONTHLY'
        ? (r.day_of_month ?? Number(ctx.today.slice(8, 10)))
        : r.frequency === 'WEEKLY'
          ? (r.day_of_week ?? null)
          : null;
    const input = {
      type,
      amount: toAmountString(r.amount),
      currency: ctx.user.currency,
      description: (r.description ?? cat.name).slice(0, 80),
      categoryId: cat.id,
      frequency: r.frequency,
      anchorDay,
      startDate:
        r.start_date && isValidYmd(r.start_date) && r.start_date >= ctx.today ? r.start_date : ctx.today,
      mode: (/\b(auto|automatically)\b/i.test(sourceText) ? 'AUTO' : 'REMIND') as 'AUTO' | 'REMIND',
      timezone: ctx.user.timezone,
    };
    const next = firstOccurrence({
      frequency: input.frequency,
      interval: 1,
      anchorDay,
      startDate: input.startDate,
      endDate: null,
    });
    const summary = `${input.description}: ${formatMoney(input.amount, ctx.user.currency)} ${describeSchedule({ frequency: input.frequency, interval: 1, anchorDay })}, first on ${formatDate(next)}`;
    const st = await this.d.state.set(ctx.user.id, 'CREATE_RECURRING', {
      type: 'create_recurring',
      input,
      summary,
    });
    return [
      buttons(
        `🔁 Set up this recurring ${type === 'INCOME' ? 'income' : 'payment'}?\n\n${summary}\n\n${input.mode === 'AUTO' ? 'It will be recorded automatically on each date.' : "On each date I'll ask you to confirm before recording it."}`,
        [
          { id: `cs:${st.id}:yes`, title: '✅ Set it up' },
          { id: `cs:${st.id}:no`, title: '❌ Cancel' },
        ],
      ),
    ];
  }

  async recurringList(ctx: Ctx): Promise<OutboundMessage[]> {
    return [text(fmt.recurringList(await this.d.recurring.list(ctx.user.id), ctx.user.currency))];
  }

  // ---------------------------------------------------------------- insights

  async insights(ctx: Ctx, rawText: string): Promise<OutboundMessage[]> {
    const res = await this.d.insights.answer(ctx.user.id, ctx.user.currency, ctx.today, rawText);
    return [text(res.text)];
  }

  help(): OutboundMessage[] {
    return [replies.help()];
  }

  unknown(): OutboundMessage[] {
    return [replies.notUnderstood()];
  }
}

function monthishLabel(start: Ymd, end: Ymd): string {
  return start === startOfMonth(start) && end === endOfMonth(start)
    ? monthLabel(start)
    : `${formatDate(start)} to ${formatDate(end)}`;
}

export { addMonths };
