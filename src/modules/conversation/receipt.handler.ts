import { addDays, formatDate, isValidYmd, type Ymd } from '../../shared/utils/dates.js';
import { formatMoney, money, toAmountString } from '../../shared/utils/money.js';
import type { ReceiptExtraction } from '../ai/ai.contract.js';
import { guessCategory } from '../categories/category-keywords.js';
import type { TransactionDraft } from '../transactions/transaction.service.js';
import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';
import { buttons, text, type ConversationDeps, type Ctx } from './deps.js';

const MAX_RECEIPT_AGE_DAYS = 366;
const LOW_CONFIDENCE = 0.7;
const MAX_ITEMS_SHOWN = 6;

const REPLY = {
  textOnly: '🧾 I can only read text messages. Please type the bill instead, e.g. "groceries 1240 at DMart".',
  noMedia: "I couldn't access that image. Please try again.",
  unreadable:
    'Sorry, I couldn\'t read that image. You can type the expense instead, e.g. "Spent 450 at DMart on groceries".',
  notReceipt:
    "That doesn't look like a bill or receipt. To record an expense, send a clear photo of the bill or just type it.",
  hardToRead: '⚠️ The photo was hard to read. Please check the total carefully.',
};

/** Wording that differs between a paper receipt and a payment-app screenshot. */
interface Wording {
  isScreenshot: boolean;
  type: 'INCOME' | 'EXPENSE';
  /** "payment" | "receipt" */
  what: string;
}

function wording(r: ReceiptExtraction): Wording {
  const isScreenshot = r.kind === 'upi_screenshot';
  return { isScreenshot, type: r.type ?? 'EXPENSE', what: isScreenshot ? 'payment' : 'receipt' };
}

function missingAmountReply(r: ReceiptExtraction, w: Wording): string {
  const from = r.merchant ? ` ${w.isScreenshot ? 'with' : 'from'} ${r.merchant}` : '';
  const example =
    w.type === 'INCOME'
      ? `Received 450 from ${r.merchant ?? 'Ramesh'}`
      : `Spent 450 at ${r.merchant ?? 'the shop'}`;
  return `I could read the ${w.what}${from} but not the ${w.isScreenshot ? 'amount' : 'total'}. Please type it, e.g. "${example}".`;
}

/** The printed date if it is plausible (not future, at most a year old), else today with a note. */
export function receiptDate(
  r: ReceiptExtraction,
  today: Ymd,
  what: string,
): { date: Ymd; note: string | null } {
  if (r.date && isValidYmd(r.date) && r.date <= today && r.date >= addDays(today, -MAX_RECEIPT_AGE_DAYS))
    return { date: r.date, note: null };
  return {
    date: today,
    note: r.date
      ? `The ${what} date (${r.date}) looks wrong, so I used today.`
      : `No date found on the ${what}, so I used today.`,
  };
}

/** "DMart - Rice, Milk, Bread", else the first items, else a generic label. */
export function receiptDescription(r: ReceiptExtraction, isScreenshot: boolean): string {
  const names = r.items
    .slice(0, 3)
    .map((i) => i.name)
    .join(', ');
  const described = r.merchant ? `${r.merchant}${r.items.length ? ` - ${names}` : ''}` : names;
  return described || (isScreenshot ? 'UPI payment' : 'Receipt');
}

function summary(r: ReceiptExtraction, w: Wording, draft: TransactionDraft, note: string | null): string {
  const m = (amount: string) => formatMoney(amount, draft.currency);
  const partyLabel = w.isScreenshot ? (w.type === 'INCOME' ? 'From' : 'Paid to') : 'Merchant';
  const items = r.items.length
    ? [
        '',
        'Items:',
        ...r.items.slice(0, MAX_ITEMS_SHOWN).map((i) => `• ${i.name}${i.amount ? ` ${m(i.amount)}` : ''}`),
        ...(r.items.length > MAX_ITEMS_SHOWN ? [`…and ${r.items.length - MAX_ITEMS_SHOWN} more`] : []),
      ]
    : [];
  return [
    w.isScreenshot ? '📲 *Payment screenshot read*' : '🧾 *Receipt scanned*',
    '',
    `${partyLabel}: ${r.merchant ?? 'not found'}`,
    `${w.isScreenshot ? 'Amount' : 'Total'}: ${m(draft.amount)}`,
    `Date: ${formatDate(draft.date)}`,
    ...(r.reference ? [`Ref: ${r.reference}`] : []),
    ...(r.tax_amount ? [`Tax: ${m(r.tax_amount)}`] : []),
    ...(r.payment_method ? [`Paid by: ${r.payment_method.replace('_', ' ').toLowerCase()}`] : []),
    `Category: ${draft.categoryName}`,
    ...items,
    ...(note ? ['', note] : []),
    ...(r.confidence < LOW_CONFIDENCE ? ['', REPLY.hardToRead] : []),
    '',
    w.type === 'INCOME' ? 'Record this income?' : 'Record this expense?',
  ].join('\n');
}

/**
 * Receipt photos and payment screenshots: download -> dedupe by image hash ->
 * extract (AI provider) -> plausibility checks -> ask the user to confirm.
 * Nothing is recorded until the user taps "Record it".
 */
export class ReceiptHandler {
  constructor(private readonly d: ConversationDeps) {}

  async handle(ctx: Ctx): Promise<OutboundMessage[]> {
    if (!this.d.ai.supportsReceipts) return [text(REPLY.textOnly)];
    if (!ctx.message.mediaId) return [text(REPLY.noMedia)];
    const dup = await this.alreadyRecorded(ctx, ctx.message.id);
    if (dup) return [text(dup)];

    const r = await this.extract(ctx, ctx.message.mediaId);
    if (!r) return [text(REPLY.unreadable)];
    if (!r.is_receipt) return [text(REPLY.notReceipt)];
    const w = wording(r);
    if (!r.total_amount || money(r.total_amount).lte(0)) return [text(missingAmountReply(r, w))];

    const { date, note } = receiptDate(r, ctx.today, w.what);
    const draft = await this.draft(ctx, r, w, date);
    const st = await this.d.state.set(ctx.user.id, 'CREATE_TRANSACTION', {
      type: 'create_tx',
      source: 'RECEIPT',
      drafts: [draft],
      reasons: ['receipt'],
      originMessageId: ctx.message.id,
    });
    return [
      buttons(summary(r, w, draft, note), [
        { id: `cs:${st.id}:yes`, title: '✅ Record it' },
        { id: `cs:${st.id}:no`, title: '❌ Cancel' },
      ]),
    ];
  }

  /** A reply when a transaction was already recorded from an identical image (same SHA-256). */
  async alreadyRecorded(ctx: Ctx, imageMessageId: string): Promise<string | null> {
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
    if (!existing) return null;
    const amount = formatMoney(existing.amount.toString(), existing.currency);
    const on = formatDate(existing.transactionDate.toISOString().slice(0, 10));
    return `🧾 I already recorded this image (${amount} on ${on}), so I didn't add it again.`;
  }

  /** Download + extraction; null (logged, content-free) when either fails. */
  private async extract(ctx: Ctx, mediaId: string): Promise<ReceiptExtraction | null> {
    try {
      const media = await this.d.provider.downloadMedia(mediaId, this.d.maxMediaBytes);
      return await this.d.ai.extractReceipt(media.data, media.mimeType, {
        today: ctx.today,
        currency: ctx.user.currency,
      });
    } catch (err) {
      this.d.logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'receipt processing failed',
      );
      return null;
    }
  }

  private async draft(ctx: Ctx, r: ReceiptExtraction, w: Wording, date: Ymd): Promise<TransactionDraft> {
    const { user } = ctx;
    const hint =
      r.category ?? guessCategory(`${r.merchant ?? ''} ${r.items.map((i) => i.name).join(' ')}`, w.type);
    const cat =
      (await this.d.categories.resolve(user.id, hint, w.type)) ?? (await this.d.categories.other(w.type));
    return {
      type: w.type,
      amount: toAmountString(r.total_amount!),
      currency: r.currency ?? user.currency,
      categoryId: cat.id,
      categoryName: cat.name,
      description: receiptDescription(r, w.isScreenshot).slice(0, 120),
      merchant: r.merchant?.slice(0, 80) ?? null,
      paymentMethod: r.payment_method,
      date,
      time: null,
      accountId: null,
      toAccountId: null,
      refundOfId: null,
    };
  }
}
