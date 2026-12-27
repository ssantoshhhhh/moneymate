import type { DatabaseClient } from '../../config/database.js';
import {
  addDays,
  addMonths,
  formatDate,
  fromDbDate,
  localDate,
  localTime,
  monthLabel,
  startOfMonth,
  endOfMonth,
  type Ymd,
} from '../../shared/utils/dates.js';
import { formatMoney, formatPercent } from '../../shared/utils/money.js';
import type { Logger } from '../../shared/utils/logger.js';
import type { BudgetService } from '../budgets/budget.service.js';
import type { FinanceService } from '../finance/finance.service.js';
import type { PrivacyService } from '../privacy/privacy.service.js';
import { specOf, type RecurringRecord, type RecurringService } from '../recurring/recurring.service.js';
import { nextOccurrence, occurrencesBetween } from '../recurring/schedule.js';
import type { ReportService } from '../reports/report.service.js';
import type { TransactionService } from '../transactions/transaction.service.js';
import type { UserRecord } from '../users/user.service.js';
import { SERVICE_WINDOW_MS, type MessageSender } from '../whatsapp/message-sender.js';
import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';
import type { NotificationLogService } from './notification-log.js';
import { buildTemplate } from './templates.js';

export const MONTHLY_SUMMARY_TIME = '09:00';

type Template = Extract<OutboundMessage, { kind: 'template' }>;

const HOUR_MS = 60 * 60 * 1000;

/** Collaborators of SchedulerService (wired in container.ts). */
export interface SchedulerServiceDeps {
  db: DatabaseClient;
  finance: FinanceService;
  budgets: BudgetService;
  recurring: RecurringService;
  transactions: TransactionService;
  reports: ReportService;
  privacy: PrivacyService;
  notifications: NotificationLogService;
  sender: MessageSender;
  logger: Logger;
}

/**
 * Time-driven work. Runs once a minute (BullMQ job scheduler => exactly one
 * run per tick cluster-wide). Every notification is claimed in
 * notification_logs first, so repeated or overlapping runs never send twice.
 */
export class SchedulerService {
  constructor(private readonly deps: SchedulerServiceDeps) {}

  async tick(now = new Date()): Promise<Record<string, number>> {
    const results: Record<string, number> = {};
    const run = async (name: string, fn: () => Promise<number>) => {
      try {
        results[name] = await fn();
      } catch (err) {
        this.deps.logger.error({ err, task: name }, 'scheduler task failed');
        results[name] = -1;
      }
    };
    await run('recurring', () => this.processRecurring(now));
    await run('upcoming', () => this.upcomingReminders(now));
    await run('daily', () => this.dailySummaries(now));
    await run('monthly', () => this.monthlySummaries(now));
    await run('hourly', () => this.hourlyReminders(now));
    return results;
  }

  async maintenance(now = new Date()): Promise<Record<string, number>> {
    return {
      budgetSweep: await this.budgetSweep(now),
      reportFilesExpired: await this.deps.reports.expireFiles(now),
      messageTextPurged: await this.deps.privacy.purgeOldMessageText(now),
      accountsDeleted: await this.deps.privacy.purgeDueDeletions(now),
    };
  }

  // ---------------------------------------------------------------- helpers

  private async send(
    user: UserRecord,
    logId: string,
    message: OutboundMessage,
    fallback: Template,
  ): Promise<void> {
    try {
      const outcome = await this.deps.sender.send(user, message, { templateFallback: fallback });
      await this.deps.notifications.complete(logId, {
        status: outcome.status === 'blocked_outside_window' ? 'SKIPPED' : 'SENT',
        outboundMessageId: outcome.messageId,
      });
    } catch (err) {
      await this.deps.notifications.complete(logId, {
        status: 'FAILED',
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  private active(where: object = {}) {
    return this.deps.db.user.findMany({
      where: { status: 'ACTIVE', consentAcceptedAt: { not: null }, ...where },
      include: { notificationPreference: true },
    });
  }

  // ---------------------------------------------------------------- recurring

  async processRecurring(now: Date): Promise<number> {
    const latestToday = localDate('Pacific/Kiritimati', now); // UTC+14: the furthest "today" anywhere
    const due = await this.deps.recurring.dueCandidates(latestToday);
    let handled = 0;
    for (const r of due) {
      const today = localDate(r.timezone, now);
      const from = fromDbDate(r.nextRunDate!);
      if (from > today) continue;
      const spec = specOf(r);
      const occurrences = occurrencesBetween(spec, from, today);
      const last = occurrences[occurrences.length - 1] ?? from;
      // Claim the advance first (compare-and-set) so concurrent runs can't both act.
      if (!(await this.deps.recurring.advance(r.id, from, nextOccurrence(spec, last), last))) continue;
      const user = await this.deps.db.user.findUnique({
        where: { id: r.userId },
        include: { notificationPreference: true },
      });
      if (!user || user.status !== 'ACTIVE') continue;
      for (const date of occurrences) {
        await this.handleOccurrence(user, r, date);
        handled += 1;
      }
    }
    return handled;
  }

  private async handleOccurrence(
    user: UserRecord & { notificationPreference: { recurringRemindersEnabled: boolean } | null },
    r: RecurringRecord,
    date: Ymd,
  ): Promise<void> {
    const amount = formatMoney(r.amount.toString(), r.currency);
    if (r.mode === 'AUTO') {
      const views = await this.deps.transactions.createMany(
        {
          userId: user.id,
          timezone: user.timezone,
          source: 'RECURRING',
          sourceMessageId: null,
          recurringId: r.id,
          recurrenceDate: date,
          actor: 'SCHEDULER',
        },
        [
          {
            type: r.type,
            amount: r.amount.toFixed(2),
            currency: r.currency,
            categoryId: r.categoryId,
            categoryName: r.category?.name ?? null,
            description: r.description,
            merchant: r.merchant,
            paymentMethod: r.paymentMethod,
            date,
            time: null,
            accountId: r.accountId,
            toAccountId: null,
            refundOfId: null,
          },
        ],
      );
      const logId = await this.deps.notifications.claim(
        user.id,
        'RECURRING_REMINDER',
        `recurring-auto:${r.id}:${date}`,
      );
      if (logId && user.notificationPreference?.recurringRemindersEnabled !== false && views.length) {
        await this.send(
          user,
          logId,
          {
            kind: 'text',
            body: `🔁 Recorded your recurring ${r.type === 'INCOME' ? 'income' : 'payment'}: ${r.description} ${amount} (${formatDate(date)}). Reply "undo" if it didn't happen.`,
          },
          buildTemplate('recurring_recorded', [r.description, amount, formatDate(date)]),
        );
      }
      return;
    }
    // REMIND: ask; only "Yes" creates the transaction (idempotent on recurring_id + date).
    const logId = await this.deps.notifications.claim(
      user.id,
      'RECURRING_REMINDER',
      `recurring:${r.id}:${date}`,
    );
    if (!logId) return;
    if (user.notificationPreference?.recurringRemindersEnabled === false) {
      await this.deps.notifications.complete(logId, { status: 'SKIPPED' });
      return;
    }
    const verb = r.type === 'INCOME' ? 'receive' : 'pay';
    await this.send(
      user,
      logId,
      {
        kind: 'buttons',
        body: `🔁 Did you ${verb} *${r.description}* (${amount}) ${date === localDate(user.timezone) ? 'today' : `on ${formatDate(date)}`}?`,
        buttons: [
          { id: `rec:yes:${r.id}:${date}`, title: '✅ Yes, record it' },
          { id: `rec:skip:${r.id}:${date}`, title: 'Skip' },
        ],
      },
      buildTemplate(
        'recurring_confirm',
        [r.description, amount, formatDate(date)],
        [`rec:yes:${r.id}:${date}`, `rec:skip:${r.id}:${date}`],
      ),
    );
  }

  async upcomingReminders(now: Date): Promise<number> {
    const latestToday = localDate('Pacific/Kiritimati', now);
    const candidates = await this.deps.recurring.upcomingCandidates(latestToday, 7);
    let sent = 0;
    for (const r of candidates) {
      if (!r.nextRunDate) continue;
      const today = localDate(r.timezone, now);
      const next = fromDbDate(r.nextRunDate);
      if (addDays(next, -r.remindDaysBefore) !== today) continue;
      const user = await this.deps.db.user.findUnique({
        where: { id: r.userId },
        include: { notificationPreference: true },
      });
      if (
        !user ||
        user.status !== 'ACTIVE' ||
        user.notificationPreference?.recurringRemindersEnabled === false
      )
        continue;
      const logId = await this.deps.notifications.claim(
        user.id,
        'RECURRING_REMINDER',
        `upcoming:${r.id}:${next}`,
      );
      if (!logId) continue;
      const amount = formatMoney(r.amount.toString(), r.currency);
      await this.send(
        user,
        logId,
        { kind: 'text', body: `⏰ Upcoming: ${r.description} ${amount} on ${formatDate(next)}.` },
        buildTemplate('recurring_upcoming', [r.description, amount, formatDate(next)]),
      );
      sent += 1;
    }
    return sent;
  }

  // ---------------------------------------------------------------- summaries

  /**
   * Hourly "anything to log?" nudge for users who turned it on (/hourly on), once per local
   * hour inside their chosen hours. Free-form text only: it is skipped when the 24 h WhatsApp
   * window is closed (no paid template every hour) and when the user was active in the last hour.
   */
  async hourlyReminders(now: Date): Promise<number> {
    const users = await this.active({ notificationPreference: { hourlyReminderEnabled: true } });
    let sent = 0;
    for (const user of users) {
      const pref = user.notificationPreference!;
      const time = localTime(user.timezone, now);
      const hour = Number(time.slice(0, 2));
      if (hour < pref.hourlyReminderStartHour || hour > pref.hourlyReminderEndHour) continue;
      const sinceInbound = user.lastInboundAt ? now.getTime() - user.lastInboundAt.getTime() : Infinity;
      if (sinceInbound >= SERVICE_WINDOW_MS || sinceInbound < HOUR_MS) continue;
      const today = localDate(user.timezone, now);
      const logId = await this.deps.notifications.claim(
        user.id,
        'EXPENSE_REMINDER',
        `hourly:${user.id}:${today}T${time.slice(0, 2)}`,
      );
      if (!logId) continue;
      const { summary: s } = await this.deps.finance.summary(user.id, user.currency, today, today, today);
      const lastSeen = localTime(user.timezone, user.lastInboundAt!);
      const body = [
        `⏰ Quick check-in: spent or received anything since ${lastSeen}? Just reply, e.g. "tea 20", or send a list.`,
        s.transactionCount === 0
          ? 'Nothing recorded today yet.'
          : `Today so far: ${formatMoney(s.netExpenses, user.currency)} spent across ${s.transactionCount} entr${s.transactionCount === 1 ? 'y' : 'ies'}.`,
        `(/hourly off to stop · /hourly ${pref.hourlyReminderStartHour}-${pref.hourlyReminderEndHour} to change hours)`,
      ].join('\n');
      const outcome = await this.deps.sender.send(user, { kind: 'text', body });
      await this.deps.notifications.complete(logId, {
        status: outcome.status === 'blocked_outside_window' ? 'SKIPPED' : 'SENT',
        outboundMessageId: outcome.messageId,
      });
      sent += 1;
    }
    return sent;
  }

  async dailySummaries(now: Date): Promise<number> {
    const users = await this.active({ notificationPreference: { dailySummaryEnabled: true } });
    let sent = 0;
    for (const user of users) {
      const pref = user.notificationPreference!;
      if (localTime(user.timezone, now) < pref.dailySummaryTime) continue;
      const today = localDate(user.timezone, now);
      const logId = await this.deps.notifications.claim(
        user.id,
        'DAILY_SUMMARY',
        `daily:${user.id}:${today}`,
      );
      if (!logId) continue;
      const { summary: s } = await this.deps.finance.summary(user.id, user.currency, today, today, today);
      const c = user.currency;
      const body =
        s.transactionCount === 0
          ? `🌙 Daily summary for ${formatDate(today)}: no transactions recorded today. Anything to add? Just type it, e.g. "Spent 120 on dinner".`
          : [
              `🌙 *Daily summary - ${formatDate(today)}*`,
              '',
              `Income: ${formatMoney(s.income, c)}`,
              `Expenses: ${formatMoney(s.netExpenses, c)}`,
              `Net Cash Flow: ${formatMoney(s.netCashFlow, c)}`,
              `Transactions: ${s.transactionCount}`,
              ...(s.highestExpense
                ? [
                    `Highest expense: ${formatMoney(s.highestExpense.amount, c)} (${s.highestExpense.description ?? s.highestExpense.category ?? 'expense'})`,
                  ]
                : []),
            ].join('\n');
      await this.send(
        user,
        logId,
        { kind: 'text', body },
        buildTemplate('daily_summary', [
          formatDate(today),
          formatMoney(s.income, c),
          formatMoney(s.netExpenses, c),
          String(s.transactionCount),
        ]),
      );
      sent += 1;
    }
    return sent;
  }

  async monthlySummaries(now: Date): Promise<number> {
    const users = await this.active({ notificationPreference: { monthlySummaryEnabled: true } });
    let sent = 0;
    for (const user of users) {
      const today = localDate(user.timezone, now);
      if (!today.endsWith('-01') || localTime(user.timezone, now) < MONTHLY_SUMMARY_TIME) continue;
      const start = addMonths(startOfMonth(today), -1);
      const end = endOfMonth(start);
      const logId = await this.deps.notifications.claim(
        user.id,
        'MONTHLY_SUMMARY',
        `monthly:${user.id}:${start.slice(0, 7)}`,
      );
      if (!logId) continue;
      const c = user.currency;
      const cmp = await this.deps.finance.comparePrevious(user.id, c, start, end, today);
      const s = cmp.current;
      if (s.transactionCount === 0) {
        await this.deps.notifications.complete(logId, { status: 'SKIPPED' });
        continue;
      }
      const budgets = await this.deps.budgets.status(user.id, c, start);
      const body = [
        `🗓️ *${monthLabel(start)} summary*`,
        '',
        `Income: ${formatMoney(s.income, c)}`,
        `Expenses: ${formatMoney(s.netExpenses, c)}`,
        `Net Cash Flow: ${formatMoney(s.netCashFlow, c)}`,
        `Savings rate: ${formatPercent(s.savingsRate)}`,
        '',
        'Top categories:',
        ...s.categories
          .slice(0, 3)
          .map((x) => `• ${x.category}: ${formatMoney(x.net, c)} (${formatPercent(x.share)})`),
        ...(budgets.length
          ? [
              '',
              'Budgets:',
              ...budgets.map(
                (b) =>
                  `• ${b.category}: ${formatPercent(b.utilisation)} used${b.status === 'Exceeded' ? ' 🔴' : ''}`,
              ),
            ]
          : []),
        '',
        cmp.previous.transactionCount
          ? `Compared with the month before: spending ${cmp.expenseChange.isNegative() ? 'down' : 'up'} ${formatPercent(cmp.expenseChangePct?.abs() ?? null)} (${formatMoney(cmp.previous.netExpenses, c)} before).`
          : '',
        `Want the full workbook? Send: "Generate my ${monthLabel(start)} report"`,
      ]
        .filter((l, i, a) => !(l === '' && a[i - 1] === ''))
        .join('\n');
      await this.send(
        user,
        logId,
        { kind: 'text', body },
        buildTemplate('monthly_summary', [
          monthLabel(start),
          formatMoney(s.income, c),
          formatMoney(s.netExpenses, c),
          formatMoney(s.netCashFlow, c),
        ]),
      );
      sent += 1;
    }
    return sent;
  }

  /** Daily safety net for budget thresholds (e.g. crossed by an edit, not a new expense). */
  async budgetSweep(now: Date): Promise<number> {
    const users = await this.active({
      notificationPreference: { budgetAlertsEnabled: true },
      budgets: { some: { effectiveTo: null } },
    });
    let sent = 0;
    for (const user of users) {
      const today = localDate(user.timezone, now);
      for (const alert of await this.deps.budgets.newAlerts(user.id, user.currency, today)) {
        const [first, ...rest] = alert.logIds;
        for (const id of rest) await this.deps.notifications.complete(id, { status: 'SENT' });
        if (first)
          await this.send(
            user,
            first,
            { kind: 'text', body: alert.text },
            buildTemplate('budget_alert', alert.templateParams),
          );
        sent += 1;
      }
    }
    return sent;
  }
}
