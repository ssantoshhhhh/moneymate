import { AppError } from '../../shared/errors/app-error.js';
import { PRIVACY_NOTICE_VERSION, RETENTION } from '../../shared/constants/privacy.js';
import { addDays, formatDate, isValidYmd, localDate, type Ymd } from '../../shared/utils/dates.js';
import { formatMoney, money, toAmountString } from '../../shared/utils/money.js';
import { AiError, type ConversationTurn } from '../ai/ai.provider.js';
import type { AiInterpretation } from '../ai/ai.contract.js';
import { guessCategory } from '../categories/category-keywords.js';
import { CommandRouter, parseCommand } from '../commands/command.router.js';
import type { TransactionDraft } from '../transactions/transaction.service.js';
import type { UserRecord } from '../users/user.service.js';
import type { MessageRow } from '../whatsapp/message.repository.js';
import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';
import { buttons, text, type ConversationDeps, type Ctx, type Reply } from './deps.js';
import * as fmt from './formatters.js';
import { IntentHandlers } from './intent-handlers.js';
import * as replies from './replies.js';
import type { PendingState } from './state.service.js';

export interface ConversationInput {
  user: UserRecord;
  message: MessageRow;
  isNewUser: boolean;
}

export type ConversationOutput = Reply;

const GREETINGS = new Set([
  'hi',
  'hello',
  'hey',
  'hii',
  'hiii',
  'namaste',
  'start',
  'menu',
  'help',
  'good morning',
  'good evening',
]);
const YES = /^(yes|y|yeah|yep|yup|ok|okay|confirm|sure|correct|haan|ha|han|ji|right|do it)\b/i;
const NO = /^(no|n|nope|cancel|stop|wrong|nahi|nah|don't|dont)\b/i;

function readMeta(message: MessageRow, key: string): string | undefined {
  const meta = message.metadata;
  if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
    const v = (meta as Record<string, unknown>)[key];
    return typeof v === 'string' ? v : undefined;
  }
  return undefined;
}

/**
 * Routes one inbound message: consent gate -> account state -> buttons /
 * commands / pending answers / AI interpretation -> intent handlers.
 */
export class ConversationService {
  private readonly handlers: IntentHandlers;
  private readonly commands: CommandRouter;

  constructor(private readonly d: ConversationDeps) {
    this.handlers = new IntentHandlers(d);
    this.commands = new CommandRouter(d, this.handlers);
  }

  async handle({ user, message, isNewUser }: ConversationInput): Promise<ConversationOutput> {
    const name = replies.displayName(user.fullName);
    const replyId = readMeta(message, 'replyId');

    // ---- Consent gate: nothing is interpreted or stored as financial data before consent.
    if (!this.d.users.hasConsented(user, PRIVACY_NOTICE_VERSION)) {
      if (replyId === replies.BUTTON_IDS.consentAccept) {
        const updated = await this.d.users.acceptConsent(user, PRIVACY_NOTICE_VERSION, message.id);
        return { user: updated, replies: [replies.welcome(name)] };
      }
      if (replyId === replies.BUTTON_IDS.consentPrivacy) return { user, replies: [replies.privacyDetails()] };
      return { user, replies: [replies.consentPrompt(name, !isNewUser)] };
    }

    const today = localDate(user.timezone, message.waTimestamp ?? new Date());
    const ctx: Ctx = { user, message, today, isNewUser };

    try {
      if (user.status === 'DELETION_REQUESTED')
        return { user, replies: await this.deletionPending(ctx, replyId) };
      switch (message.type) {
        case 'INTERACTIVE':
          return { user, replies: await this.handleButton(ctx, replyId) };
        case 'TEXT':
          return { user, replies: await this.handleText(ctx, message.textContent ?? '', 'TEXT') };
        case 'AUDIO':
          return { user, replies: await this.handleVoice(ctx) };
        case 'IMAGE':
          return { user, replies: await this.handleReceipt(ctx) };
        case 'DOCUMENT':
          return { user, replies: [text("I can't read documents yet. To scan a bill, send it as a photo.")] };
        case 'REACTION':
          return { user, replies: [] };
        default:
          return { user, replies: [replies.unsupportedMessage()] };
      }
    } catch (err) {
      if (err instanceof AppError && err.expose) return { user, replies: [text(err.message)] };
      throw err;
    }
  }

  // ------------------------------------------------------------------ text

  async handleText(ctx: Ctx, raw: string, source: 'TEXT' | 'VOICE'): Promise<OutboundMessage[]> {
    const input = raw.trim();
    if (!input) return [replies.unsupportedMessage()];

    const command = source === 'TEXT' ? parseCommand(input) : null;
    if (command) return this.commands.handle(ctx, command);
    if (GREETINGS.has(input.toLowerCase().replace(/[!.?]+$/, ''))) return this.handlers.help();

    const pending = await this.d.state.get(ctx.user.id);
    if (pending?.kind === 'AWAITING_CONFIRMATION') {
      if (YES.test(input) && input.split(/\s+/).length <= 3) return this.resolvePending(ctx, pending, true);
      if (NO.test(input) && input.split(/\s+/).length <= 3) return this.resolvePending(ctx, pending, false);
    }
    const clarify = pending?.payload.type === 'clarify' ? pending.payload : null;

    const { ai, degraded } = await this.interpret(ctx, input, source, clarify);
    if (pending) await this.d.state.clear(ctx.user.id, pending.id);
    const sourceText = clarify ? `${clarify.text} ${input}` : input;

    const out = await this.dispatch(ctx, ai, sourceText, input, source);
    if (degraded && ai.intent === 'CREATE_TRANSACTION') out.push(text(replies.aiDegraded()));
    return out;
  }

  private async dispatch(
    ctx: Ctx,
    ai: AiInterpretation,
    sourceText: string,
    raw: string,
    source: 'TEXT' | 'VOICE',
  ): Promise<OutboundMessage[]> {
    const h = this.handlers;
    switch (ai.intent) {
      case 'CREATE_TRANSACTION':
        return h.recordTransactions(ctx, ai, sourceText, source);
      case 'UPDATE_TRANSACTION':
        return h.updateTransaction(ctx, ai, sourceText);
      case 'DELETE_TRANSACTION':
        return h.deleteTransaction(ctx, ai, raw);
      case 'GET_BALANCE':
        return h.balance(ctx);
      case 'GET_SUMMARY':
        return h.summary(ctx, ai, sourceText);
      case 'GET_TRANSACTIONS':
        return h.transactionsList(ctx, ai, sourceText);
      case 'GET_REPORT':
        return h.report(ctx, ai, sourceText);
      case 'SET_BUDGET':
        return h.setBudget(ctx, ai, sourceText);
      case 'GET_BUDGET':
        return h.budgetStatus(ctx);
      case 'CREATE_SAVINGS_GOAL':
        return h.createGoal(ctx, ai, sourceText);
      case 'ADD_GOAL_CONTRIBUTION':
        return h.contribute(ctx, ai, sourceText);
      case 'GET_GOALS':
        return h.goalsList(ctx);
      case 'CREATE_RECURRING':
        return h.createRecurring(ctx, ai, sourceText);
      case 'GET_RECURRING_TRANSACTIONS':
        return h.recurringList(ctx);
      case 'GET_FINANCIAL_INSIGHTS':
        return h.insights(ctx, raw);
      case 'HELP':
        return h.help();
      default:
        return h.unknown();
    }
  }

  /** Primary model first; on failure fall back to the deterministic interpreter. */
  private async interpret(
    ctx: Ctx,
    input: string,
    source: 'TEXT' | 'VOICE',
    clarify: { text: string; question: string; intent: string } | null,
  ): Promise<{ ai: AiInterpretation; degraded: boolean }> {
    const [categories, accounts, recent] = await Promise.all([
      this.d.categories.names(ctx.user.id),
      this.d.accounts.list(ctx.user.id),
      this.recentTurns(ctx),
    ]);
    const req = {
      text: input,
      source,
      today: ctx.today,
      localTime: new Intl.DateTimeFormat('en-GB', {
        timeZone: ctx.user.timezone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(new Date()),
      timezone: ctx.user.timezone,
      currency: ctx.user.currency,
      categories,
      accounts: accounts.map((a) => a.name),
      pending: clarify
        ? { intent: clarify.intent, question: clarify.question, draft: { text: clarify.text } }
        : null,
      recent,
    };
    try {
      return { ai: await this.d.ai.interpret(req), degraded: false };
    } catch (err) {
      if (!(err instanceof AiError) || this.d.ai === this.d.fallbackAi) throw err;
      this.d.logger.warn({ code: err.code }, 'AI interpretation failed - using rule-based fallback');
      return { ai: await this.d.fallbackAi.interpret(req), degraded: true };
    }
  }

  private async recentTurns(ctx: Ctx): Promise<ConversationTurn[]> {
    const rows = await this.d.db.whatsAppMessage.findMany({
      where: {
        userId: ctx.user.id,
        id: { not: ctx.message.id },
        textContent: { not: null },
        createdAt: { gt: new Date(Date.now() - 30 * 60_000) },
      },
      orderBy: { createdAt: 'desc' },
      take: 6,
      select: { direction: true, textContent: true },
    });
    return rows.reverse().map((r) => ({
      role: r.direction === 'INBOUND' ? 'user' : 'assistant',
      text: (r.textContent ?? '').slice(0, 300),
    }));
  }

  // ------------------------------------------------------------------ buttons & confirmations

  private async handleButton(ctx: Ctx, replyId: string | undefined): Promise<OutboundMessage[]> {
    if (!replyId) return [replies.expiredButton()];
    if (replyId === replies.BUTTON_IDS.consentAccept) return this.handlers.help();
    if (replyId === replies.BUTTON_IDS.consentPrivacy)
      return this.commands.handle(ctx, { name: 'privacy', args: '' });

    let m = /^cs:([0-9a-f-]{36}):(yes|no)$/.exec(replyId);
    if (m) {
      const pending = await this.d.state.get(ctx.user.id);
      if (!pending || pending.id !== m[1])
        return [text('That question has expired. Please send your message again.')];
      return this.resolvePending(ctx, pending, m[2] === 'yes');
    }
    m = /^tx:undo:([0-9a-f-]{36})$/.exec(replyId);
    if (m) {
      const views = await this.d.transactions.bySourceMessage(ctx.user.id, m[1]!);
      if (views.length === 0) return [text('Nothing to undo. It may already have been removed.')];
      await this.d.transactions.softDelete(
        ctx.user.id,
        views.map((v) => v.id),
        ctx.message.id,
      );
      const summary = views
        .filter((v) => v.transferDirection !== 'IN')
        .map((v) => `${formatMoney(v.amount, v.currency)} ${v.description ?? v.category ?? ''}`.trim())
        .join(', ');
      return [text(`↩️ Undone: removed ${summary}.`)];
    }
    m = /^rec:(yes|skip):([0-9a-f-]{36}):(\d{4}-\d{2}-\d{2})$/.exec(replyId);
    if (m && isValidYmd(m[3]!)) return this.confirmOccurrence(ctx, m[2]!, m[3]!, m[1] === 'yes');
    return [replies.expiredButton()];
  }

  private async resolvePending(ctx: Ctx, pending: PendingState, yes: boolean): Promise<OutboundMessage[]> {
    await this.d.state.clear(ctx.user.id, pending.id);
    const p = pending.payload;
    if (!yes) {
      return [
        text(
          p.type === 'delete_account'
            ? 'Okay, your account stays as it is.'
            : p.type === 'delete_tx'
              ? 'Okay, I kept it.'
              : 'Okay, cancelled. Nothing was recorded.',
        ),
      ];
    }
    switch (p.type) {
      case 'create_tx': {
        const notes = p.reasons.filter((r) => r.startsWith('note:')).map((r) => r.slice(5));
        if (p.source === 'RECEIPT') {
          const dup = await this.receiptAlreadyRecorded(ctx, p.originMessageId);
          if (dup) return [text(dup)];
        }
        return this.handlers.commitDrafts(ctx, p.drafts, notes, p.source, p.originMessageId);
      }
      case 'delete_tx': {
        const n = await this.d.transactions.softDelete(ctx.user.id, p.ids, ctx.message.id);
        return [text(n ? `🗑️ Deleted ${p.summary}.` : 'That transaction was already removed.')];
      }
      case 'create_recurring': {
        await this.d.recurring.create(ctx.user.id, p.input);
        return [
          text(
            `🔁 Done! ${p.summary}.\n\nSee all with /recurring. It isn't counted as spending until it actually happens.`,
          ),
        ];
      }
      case 'delete_account': {
        const at = await this.d.privacy.requestDeletion(ctx.user);
        return [
          text(
            `🗑️ Your account is scheduled for permanent deletion on ${formatDate(at.toISOString().slice(0, 10))}. Changed your mind? Send /canceldelete before then.`,
          ),
        ];
      }
      case 'clarify':
        return [text('Please answer the question above, or send a new message.')];
    }
  }

  private async confirmOccurrence(
    ctx: Ctx,
    recurringId: string,
    date: Ymd,
    yes: boolean,
  ): Promise<OutboundMessage[]> {
    const r = await this.d.recurring.get(ctx.user.id, recurringId);
    if (!r) return [text('That recurring payment no longer exists.')];
    if (!yes) return [text(`Okay, skipped ${r.description} for ${formatDate(date)}.`)];
    const views = await this.d.transactions.createMany(
      {
        userId: ctx.user.id,
        timezone: ctx.user.timezone,
        source: 'RECURRING',
        sourceMessageId: null,
        recurringId: r.id,
        recurrenceDate: date,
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
    return [text(fmt.recorded(views, ctx.today)), ...(await this.handlers.budgetAlerts(ctx, views))];
  }

  private async deletionPending(ctx: Ctx, replyId: string | undefined): Promise<OutboundMessage[]> {
    const raw = (ctx.message.textContent ?? '').trim().toLowerCase();
    if (raw.startsWith('/canceldelete') || replyId === 'del:cancel')
      return this.commands.handle(ctx, { name: 'canceldelete', args: '' });
    if (raw.startsWith('/export')) return this.commands.handle(ctx, { name: 'export', args: '' });
    const at = new Date(
      (ctx.user.deletionRequestedAt ?? new Date()).getTime() + RETENTION.deletionGraceDays * 86_400_000,
    );
    return [
      text(
        `Your account is scheduled for deletion on ${formatDate(at.toISOString().slice(0, 10))}, so I'm not recording anything new. Send /canceldelete to keep your account, or /export to download your data.`,
      ),
    ];
  }

  // ------------------------------------------------------------------ voice

  private async handleVoice(ctx: Ctx): Promise<OutboundMessage[]> {
    const { message } = ctx;
    if (!this.d.ai.supportsVoice) {
      return [
        text(
          '🎙️ I can only read text messages. Please type it instead, for example:\nlunch 150\nauto 60\ngroceries 420',
        ),
      ];
    }
    if (!message.mediaId) return [text("I couldn't access that voice note. Please try again.")];
    let transcript: string;
    try {
      const media = await this.d.provider.downloadMedia(message.mediaId, this.d.maxMediaBytes);
      transcript = (await this.d.ai.transcribe(media.data, media.mimeType)).text;
    } catch (err) {
      this.d.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'voice processing failed',
      );
      return [text("Sorry, I couldn't process that voice note. Please type your message instead.")];
    }
    if (!transcript || transcript.length < 2)
      return [text("I couldn't hear anything in that voice note. Please try again or type it.")];
    // Keep the transcript as the message text (context + retention policy apply).
    await this.d.db.whatsAppMessage.update({
      where: { id: message.id },
      data: { textContent: transcript.slice(0, 2000) },
    });
    const out = await this.handleText(ctx, transcript, 'VOICE');
    return [text(`🎙️ I heard: “${transcript.slice(0, 500)}”`), ...out];
  }

  // ------------------------------------------------------------------ receipts

  private async receiptAlreadyRecorded(ctx: Ctx, imageMessageId: string): Promise<string | null> {
    const image = await this.d.db.whatsAppMessage.findUnique({
      where: { id: imageMessageId },
      select: { mediaSha256: true },
    });
    if (!image?.mediaSha256) return null;
    const existing = await this.d.db.transaction.findFirst({
      where: {
        userId: ctx.user.id,
        source: 'RECEIPT',
        deletedAt: null,
        sourceMessage: { mediaSha256: image.mediaSha256 },
      },
      select: { transactionDate: true, amount: true, currency: true },
    });
    return existing
      ? `🧾 This receipt was already recorded (${formatMoney(existing.amount.toString(), existing.currency)} on ${formatDate(existing.transactionDate.toISOString().slice(0, 10))}), so I didn't add it again.`
      : null;
  }

  private async handleReceipt(ctx: Ctx): Promise<OutboundMessage[]> {
    const { message, user } = ctx;
    if (!this.d.ai.supportsReceipts) {
      return [
        text(
          '🧾 I can only read text messages. Please type the bill instead, e.g. "groceries 1240 at DMart".',
        ),
      ];
    }
    if (!message.mediaId) return [text("I couldn't access that image. Please try again.")];
    const dup = await this.receiptAlreadyRecorded(ctx, message.id);
    if (dup) return [text(dup)];

    let r;
    try {
      const media = await this.d.provider.downloadMedia(message.mediaId, this.d.maxMediaBytes);
      r = await this.d.ai.extractReceipt(media.data, media.mimeType, {
        today: ctx.today,
        currency: user.currency,
      });
    } catch (err) {
      this.d.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'receipt processing failed',
      );
      return [
        text(
          'Sorry, I couldn\'t read that image. You can type the expense instead, e.g. "Spent 450 at DMart on groceries".',
        ),
      ];
    }
    const isScreenshot = r.kind === 'upi_screenshot';
    const txType = r.type ?? 'EXPENSE';
    const what = isScreenshot ? 'payment' : 'receipt';
    if (!r.is_receipt)
      return [
        text(
          "That doesn't look like a bill or receipt. To record an expense, send a clear photo of the bill or just type it.",
        ),
      ];
    if (!r.total_amount || money(r.total_amount).lte(0)) {
      return [
        text(
          `I could read the ${what}${r.merchant ? ` ${isScreenshot ? 'with' : 'from'} ${r.merchant}` : ''} but not the ${isScreenshot ? 'amount' : 'total'}. Please type it, e.g. "${txType === 'INCOME' ? `Received 450 from ${r.merchant ?? 'Ramesh'}` : `Spent 450 at ${r.merchant ?? 'the shop'}`}".`,
        ),
      ];
    }

    const notes: string[] = [];
    let date: Ymd = ctx.today;
    if (r.date && isValidYmd(r.date) && r.date <= ctx.today && r.date >= addDays(ctx.today, -366))
      date = r.date;
    else
      notes.push(
        r.date
          ? `The ${what} date (${r.date}) looks wrong, so I used today.`
          : `No date found on the ${what}, so I used today.`,
      );

    const kindHint =
      r.category ?? guessCategory(`${r.merchant ?? ''} ${r.items.map((i) => i.name).join(' ')}`, txType);
    const cat =
      (await this.d.categories.resolve(user.id, kindHint, txType)) ?? (await this.d.categories.other(txType));
    const description =
      (r.merchant
        ? `${r.merchant}${
            r.items.length
              ? ` - ${r.items
                  .slice(0, 3)
                  .map((i) => i.name)
                  .join(', ')}`
              : ''
          }`
        : r.items
            .slice(0, 3)
            .map((i) => i.name)
            .join(', ')) || (isScreenshot ? 'UPI payment' : 'Receipt');
    const draft: TransactionDraft = {
      type: txType,
      amount: toAmountString(r.total_amount),
      currency: r.currency ?? user.currency,
      categoryId: cat.id,
      categoryName: cat.name,
      description: description.slice(0, 120),
      merchant: r.merchant?.slice(0, 80) ?? null,
      paymentMethod: r.payment_method,
      date,
      time: null,
      accountId: null,
      toAccountId: null,
      refundOfId: null,
    };
    const st = await this.d.state.set(user.id, 'CREATE_TRANSACTION', {
      type: 'create_tx',
      source: 'RECEIPT',
      drafts: [draft],
      reasons: ['receipt'],
      originMessageId: message.id,
    });
    const lines = [
      isScreenshot ? '📲 *Payment screenshot read*' : '🧾 *Receipt scanned*',
      '',
      `${isScreenshot ? (txType === 'INCOME' ? 'From' : 'Paid to') : 'Merchant'}: ${r.merchant ?? 'not found'}`,
      `${isScreenshot ? 'Amount' : 'Total'}: ${formatMoney(draft.amount, draft.currency)}`,
      `Date: ${formatDate(date)}`,
      ...(r.reference ? [`Ref: ${r.reference}`] : []),
      ...(r.tax_amount ? [`Tax: ${formatMoney(r.tax_amount, draft.currency)}`] : []),
      ...(r.payment_method ? [`Paid by: ${r.payment_method.replace('_', ' ').toLowerCase()}`] : []),
      `Category: ${cat.name}`,
      ...(r.items.length
        ? [
            '',
            'Items:',
            ...r.items
              .slice(0, 6)
              .map((i) => `• ${i.name}${i.amount ? ` ${formatMoney(i.amount, draft.currency)}` : ''}`),
            ...(r.items.length > 6 ? [`…and ${r.items.length - 6} more`] : []),
          ]
        : []),
      ...(notes.length ? ['', ...notes] : []),
      ...(r.confidence < 0.7 ? ['', '⚠️ The photo was hard to read. Please check the total carefully.'] : []),
      '',
      txType === 'INCOME' ? 'Record this income?' : 'Record this expense?',
    ];
    return [
      buttons(lines.join('\n'), [
        { id: `cs:${st.id}:yes`, title: '✅ Record it' },
        { id: `cs:${st.id}:no`, title: '❌ Cancel' },
      ]),
    ];
  }
}
