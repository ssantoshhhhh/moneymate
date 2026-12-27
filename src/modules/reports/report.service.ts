import type { DatabaseClient } from '../../config/database.js';
import type { GeneratedReport, TransactionType } from '../../generated/prisma/client.js';
import { JOB_OPTIONS, jobIds, type Queues } from '../../jobs/queues.js';
import {
  addDays,
  addMonths,
  diffDays,
  formatDate,
  fromDbDate,
  localDate,
  toDbDate,
  type Ymd,
} from '../../shared/utils/dates.js';
import { formatMoney } from '../../shared/utils/money.js';
import type { Logger } from '../../shared/utils/logger.js';
import type { BudgetService } from '../budgets/budget.service.js';
import { summarize } from '../finance/calculator.js';
import type { FinanceService } from '../finance/finance.service.js';
import { describeSchedule } from '../recurring/schedule.js';
import type { RecurringService } from '../recurring/recurring.service.js';
import type { UserRecord } from '../users/user.service.js';
import type { MessageSender } from '../whatsapp/message-sender.js';
import type { WhatsAppProvider } from '../whatsapp/whatsapp.provider.js';
import type { ReportFileStore } from './file-store.js';
import {
  buildReportPayload,
  monthsInRange,
  reportFileName,
  reportTitle,
  type ReportFormat,
  type ReportKind,
  type ReportPayload,
  type ReportScope,
} from './report-payload.js';
import type { ReportingClient } from './reporting.client.js';

export const MIME = {
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  PDF: 'application/pdf',
} as const;

export const MAX_REPORT_DAYS = 366 * 3;

export interface ReportRequest {
  type: ReportKind;
  scope: ReportScope;
  format: ReportFormat;
  start: Ymd;
  end: Ymd;
  categoryId: string | null;
  categoryName: string | null;
}

const REUSABLE = ['GENERATED', 'UPLOADED', 'SENT', 'DELIVERED'] as const;

/** Collaborators of ReportService (wired in container.ts). */
export interface ReportServiceDeps {
  db: DatabaseClient;
  finance: FinanceService;
  budgets: BudgetService;
  recurring: RecurringService;
  files: ReportFileStore;
  client: ReportingClient;
  provider: WhatsAppProvider;
  sender: MessageSender;
  queues: Pick<Queues, 'reports'>;
  logger: Logger;
  retentionHours: number;
}

/**
 * Report lifecycle: request -> (reuse | build+verify+render) -> store ->
 * upload -> send -> delivery tracking. A report is only described as
 * delivered after WhatsApp accepted the document message.
 */
export class ReportService {
  constructor(private readonly deps: ReportServiceDeps) {}

  get available(): boolean {
    return this.deps.client.configured;
  }

  async request(user: UserRecord, req: ReportRequest): Promise<GeneratedReport> {
    const title = reportTitle(req.type, req.scope, req.start, req.end, req.categoryName);
    const report = await this.deps.db.generatedReport.create({
      data: {
        userId: user.id,
        type: req.type,
        scope: req.scope,
        format: req.format,
        startDate: toDbDate(req.start),
        endDate: toDbDate(req.end),
        filters: req.categoryId ? { categoryId: req.categoryId, categoryName: req.categoryName } : {},
        timezone: user.timezone,
        currency: user.currency,
        fileName: reportFileName(title, req.format),
        dataVersion: 'pending',
        status: 'PENDING',
      },
    });
    await this.deps.queues.reports.add(
      'generate',
      { reportId: report.id },
      { ...JOB_OPTIONS.reports, jobId: jobIds.report(report.id) },
    );
    return report;
  }

  history(userId: string, limit = 5): Promise<GeneratedReport[]> {
    return this.deps.db.generatedReport.findMany({
      where: { userId, status: { not: 'PENDING' } },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }

  /** Re-request a previous report (regenerated automatically if the data changed). */
  async resend(user: UserRecord, reportId: string): Promise<GeneratedReport | null> {
    const prev = await this.deps.db.generatedReport.findFirst({ where: { id: reportId, userId: user.id } });
    if (!prev) return null;
    const filters = (prev.filters ?? {}) as { categoryId?: string; categoryName?: string };
    return this.request(user, {
      type: prev.type,
      scope: prev.scope,
      format: prev.format,
      start: fromDbDate(prev.startDate),
      end: fromDbDate(prev.endDate),
      categoryId: filters.categoryId ?? null,
      categoryName: filters.categoryName ?? null,
    });
  }

  /** Job processor entry point. */
  async generateAndDeliver(reportId: string): Promise<'sent' | 'skipped'> {
    const report = await this.deps.db.generatedReport.findUnique({
      where: { id: reportId },
      include: { user: true },
    });
    if (!report || !['PENDING', 'GENERATING', 'GENERATED'].includes(report.status)) return 'skipped';
    const user = report.user;
    const start = fromDbDate(report.startDate);
    const end = fromDbDate(report.endDate);
    const filters = (report.filters ?? {}) as { categoryId?: string; categoryName?: string };

    await this.deps.db.generatedReport.update({ where: { id: reportId }, data: { status: 'GENERATING' } });
    const dataVersion = await this.deps.finance.dataVersion(user.id, start, end);

    // ---- Reuse an identical, still-valid file.
    let file: Buffer | null = null;
    let storageKey: string | null = null;
    let summaryJson: Record<string, unknown> | null = null;
    let generatorVersion: string | null = null;
    let sha: string | null = null;
    const reusable = await this.deps.db.generatedReport.findFirst({
      where: {
        userId: user.id,
        id: { not: reportId },
        type: report.type,
        scope: report.scope,
        format: report.format,
        startDate: report.startDate,
        endDate: report.endDate,
        dataVersion,
        status: { in: [...REUSABLE] },
        storageKey: { not: null },
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (
      reusable?.storageKey &&
      JSON.stringify(reusable.filters ?? {}) === JSON.stringify(report.filters ?? {}) &&
      (await this.deps.files.exists(reusable.storageKey))
    ) {
      file = await this.deps.files.get(reusable.storageKey);
      storageKey = reusable.storageKey;
      summaryJson = reusable.summary as Record<string, unknown>;
      generatorVersion = reusable.generatorVersion;
      sha = reusable.fileSha256;
      this.deps.logger.info({ reportId, reusedFrom: reusable.id }, 'report reused (data unchanged)');
    }

    if (!file) {
      const today = localDate(user.timezone);
      const payload = await this.buildPayload(user, report, start, end, today, filters);
      const rendered = await this.deps.client.render(payload, report.format);
      file = rendered.data;
      sha = rendered.sha256;
      generatorVersion = rendered.generatorVersion;
      storageKey = await this.deps.files.put(user.id, report.format === 'PDF' ? 'pdf' : 'xlsx', file);
      summaryJson = {
        totalIncome: payload.summary.totalIncome,
        totalExpenses: payload.summary.netExpenses,
        netCashFlow: payload.summary.netCashFlow,
        transactionCount: payload.summary.transactionCount,
        checks: rendered.checks.length,
      };
    }

    await this.deps.db.generatedReport.update({
      where: { id: reportId },
      data: {
        status: 'GENERATED',
        storageKey,
        fileSizeBytes: file.length,
        fileSha256: sha,
        dataVersion,
        summary: summaryJson as object,
        generatorVersion,
        generatedAt: new Date(),
        expiresAt: new Date(Date.now() + this.deps.retentionHours * 3600_000),
      },
    });

    // ---- Upload + send. Delivery is confirmed by the outbound processor.
    const { mediaId } = await this.deps.provider.uploadMedia(file, MIME[report.format], report.fileName);
    await this.deps.db.generatedReport.update({
      where: { id: reportId },
      data: { status: 'UPLOADED', whatsappMediaId: mediaId },
    });
    const caption = this.caption(report.type, report.format, start, end, report.currency, summaryJson ?? {});
    const outcome = await this.deps.sender.send(user, {
      kind: 'document',
      mediaId,
      filename: report.fileName,
      caption,
    });
    if (outcome.status === 'blocked_outside_window') {
      await this.deps.db.generatedReport.update({
        where: { id: reportId },
        data: { status: 'FAILED', errorMessage: 'WhatsApp 24h window closed' },
      });
      return 'skipped';
    }
    await this.deps.db.generatedReport.update({
      where: { id: reportId },
      data: { outboundMessageId: outcome.messageId },
    });
    return 'sent';
  }

  private async buildPayload(
    user: UserRecord,
    report: GeneratedReport,
    start: Ymd,
    end: Ymd,
    today: Ymd,
    filters: { categoryId?: string; categoryName?: string },
  ): Promise<ReportPayload> {
    const types: TransactionType[] | undefined =
      report.scope === 'INCOME_ONLY'
        ? ['INCOME']
        : report.scope === 'EXPENSE_ONLY' || report.scope === 'CATEGORY'
          ? ['EXPENSE', 'REFUND']
          : undefined;
    const rows = await this.deps.finance.ledger(user.id, start, end, {
      ...(types && { types }),
      ...(report.scope === 'CATEGORY' && filters.categoryId && { categoryIds: [filters.categoryId] }),
    });
    // Isolation check input: ids that genuinely belong to this user in range.
    const owned = await this.deps.db.transaction.findMany({
      where: { userId: user.id, transactionDate: { gte: toDbDate(start), lte: toDbDate(end) } },
      select: { id: true },
    });

    const span = diffDays(start, end) + 1;
    const prevEnd = addDays(start, -1);
    const isMonth = report.type === 'MONTHLY';
    const prevStart = isMonth ? addMonths(start, -1) : addDays(start, -span);
    const prevRows = await this.deps.finance.ledger(user.id, prevStart, prevEnd, types ? { types } : {});
    const previous = summarize(prevRows, { currency: user.currency, start: prevStart, end: prevEnd });

    const withBudgets = report.scope !== 'INCOME_ONLY';
    const budgetsByMonth = withBudgets
      ? await Promise.all(
          monthsInRange(start, end).map(async (month) => ({
            month,
            statuses: (await this.deps.budgets.status(user.id, user.currency, month)).filter(
              (s) => report.scope !== 'CATEGORY' || s.categoryId === filters.categoryId,
            ),
          })),
        )
      : [];

    const schedules = await this.deps.recurring.list(user.id);
    const recurring = schedules
      .filter(
        (r) =>
          report.scope === 'FULL' ||
          (report.scope === 'INCOME_ONLY' ? r.type === 'INCOME' : r.type === 'EXPENSE'),
      )
      .map((r) => ({
        description: r.description,
        category: r.category?.name ?? null,
        type: r.type,
        amount: r.amount.toFixed(2),
        frequency: describeSchedule(r),
        nextPaymentDate: r.nextRunDate ? fromDbDate(r.nextRunDate) : null,
        status: r.status,
        mode: r.mode,
      }));

    const balances =
      report.scope === 'FULL'
        ? await this.deps.finance.periodBalances(user.id, start, end)
        : { opening: null, closing: null, note: 'Not shown for filtered reports.' };

    const { payload } = buildReportPayload({
      reportId: report.id,
      type: report.type,
      scope: report.scope,
      format: report.format,
      start,
      end,
      today,
      timezone: user.timezone,
      currency: user.currency,
      userDisplayName: user.fullName,
      scopeCategory: filters.categoryName ?? null,
      rows,
      ownedIds: new Set(owned.map((o) => o.id)),
      previous,
      budgetsByMonth,
      recurring,
      balances,
      generatedAt: new Date(),
    });
    return payload;
  }

  caption(
    type: ReportKind,
    format: ReportFormat,
    start: Ymd,
    end: Ymd,
    currency: string,
    s: Record<string, unknown>,
  ): string {
    const title =
      type === 'CUSTOM'
        ? 'Your custom financial report is ready!'
        : `Your ${reportTitle(type, 'FULL', start, end, null).replace(' Financial Report', '')} report is ready!`;
    const count = Number(s.transactionCount ?? 0);
    const lines = [`📊 ${title}`, ''];
    if (type === 'CUSTOM' || type === 'WEEKLY')
      lines.push(`Period: ${formatDate(start)} to ${formatDate(end)}`, '');
    if (count === 0) lines.push('No transactions were recorded in this period.');
    else {
      lines.push(
        `Total Income: ${formatMoney(String(s.totalIncome ?? '0'), currency)}`,
        `Total Expenses: ${formatMoney(String(s.totalExpenses ?? '0'), currency)}`,
        `Net Cash Flow: ${formatMoney(String(s.netCashFlow ?? '0'), currency)}`,
        `Total Transactions: ${count}`,
      );
    }
    lines.push(
      '',
      format === 'PDF'
        ? 'Your PDF statement is attached.'
        : 'Your detailed Excel workbook is attached with transactions, daily breakdown, category, income, expense and budget analysis.',
    );
    return lines.join('\n');
  }

  // ---- Delivery tracking (called by the outbound / status processors) ----

  async onOutbound(
    messageId: string,
    event: 'ACCEPTED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED',
  ): Promise<void> {
    const report = await this.deps.db.generatedReport.findFirst({ where: { outboundMessageId: messageId } });
    if (!report) return;
    const next =
      event === 'ACCEPTED' || event === 'SENT' ? 'SENT' : event === 'FAILED' ? 'FAILED' : 'DELIVERED';
    const rank: Record<string, number> = { UPLOADED: 0, SENT: 1, DELIVERED: 2, FAILED: 3 };
    if ((rank[next] ?? 0) <= (rank[report.status] ?? 0) && next !== 'FAILED') return;
    await this.deps.db.generatedReport.update({
      where: { id: report.id },
      data: {
        status: next,
        ...(next === 'FAILED' && { errorMessage: 'WhatsApp could not deliver the document' }),
      },
    });
    if (next === 'FAILED') {
      const user = await this.deps.db.user.findUnique({ where: { id: report.userId } });
      if (user) {
        await this.deps.sender.send(user, {
          kind: 'text',
          body: "Sorry, WhatsApp couldn't deliver your report file. Please ask again in a moment and I'll resend it.",
        });
      }
    }
  }

  async onFinalFailure(reportId: string, err: Error): Promise<void> {
    const report = await this.deps.db.generatedReport.findUnique({
      where: { id: reportId },
      include: { user: true },
    });
    if (!report || ['SENT', 'DELIVERED'].includes(report.status)) return;
    await this.deps.db.generatedReport.update({
      where: { id: reportId },
      data: { status: 'FAILED', errorMessage: err.message.slice(0, 300) },
    });
    await this.deps.sender.send(report.user, {
      kind: 'text',
      body: "Sorry, I couldn't generate your report right now. Nothing was sent. Please try again in a few minutes.",
    });
  }

  /** Deletes expired report files (retention). */
  async expireFiles(now = new Date()): Promise<number> {
    const expired = await this.deps.db.generatedReport.findMany({
      where: { expiresAt: { lt: now }, storageKey: { not: null } },
      take: 500,
    });
    for (const r of expired) {
      if (r.storageKey) await this.deps.files.delete(r.storageKey);
      await this.deps.db.generatedReport.update({
        where: { id: r.id },
        // Keep the delivery outcome (SENT/DELIVERED/FAILED) for history; only
        // undelivered files become EXPIRED.
        data: {
          storageKey: null,
          ...(['PENDING', 'GENERATING', 'GENERATED', 'UPLOADED'].includes(r.status) && { status: 'EXPIRED' }),
        },
      });
    }
    return expired.length;
  }
}
