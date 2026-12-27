import { findAmounts } from '../../shared/utils/amounts.js';
import { addDays, formatDate, isValidYmd, type Ymd } from '../../shared/utils/dates.js';
import { formatMoney, money, toAmountString } from '../../shared/utils/money.js';
import type { ReceiptExtraction } from '../ai/ai.contract.js';
import { describe, findCategoryMention } from '../ai/rules/text-features.js';
import { guessCategory } from '../categories/category-keywords.js';
import type { TransactionDraft } from '../transactions/transaction.service.js';
import type { OutboundMessage } from '../whatsapp/whatsapp.types.js';
import { buttons, text, type ConversationDeps, type Ctx } from './deps.js';
import type { PendingState } from './state.service.js';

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
  labelTip: 'Tip: reply with what it was for (e.g. "ice cream") to label it.',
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

/** What the user said the payment was for: a photo caption, or a reply to the scan. */
export interface PaymentLabel {
  /** "Ice Cream" - the user's words without amounts and filler. */
  description: string | null;
  /** Category named or implied by the words ("groceries", "ice cream" -> Food). */
  categoryHint: string | null;
  /** An amount typed in the label ("ice cream 120"), when there is exactly one. */
  amount: string | null;
}

export function parseLabel(words: string, type: 'INCOME' | 'EXPENSE', categoryNames: string[]): PaymentLabel {
  const amounts = findAmounts(words);
  return {
    description: describe(words, amounts, null),
    categoryHint: findCategoryMention(words, categoryNames) ?? guessCategory(words.toLowerCase(), type),
    amount: amounts.length === 1 ? toAmountString(amounts[0]!.value) : null,
  };
}

const positive = (amount: string | null | undefined): amount is string =>
  Boolean(amount) && money(amount!).gt(0);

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

/** Which amount to record: the image's, else the caption's - with a note when they disagree. */
function chooseAmount(
  r: ReceiptExtraction,
  label: PaymentLabel | null,
  w: Wording,
  currency: string,
): { amount: string | null; note: string | null } {
  const fromImage = positive(r.total_amount) ? r.total_amount : null;
  const fromLabel = positive(label?.amount) ? label!.amount : null;
  if (!fromImage)
    return {
      amount: fromLabel,
      note: fromLabel
        ? `I couldn't read the amount on the ${w.what}, so I used ${formatMoney(fromLabel, currency)} from your caption.`
        : null,
    };
  if (fromLabel && !money(fromLabel).eq(money(fromImage)))
    return {
      amount: fromImage,
      note: `Your caption says ${formatMoney(fromLabel, currency)} but the ${w.what} shows ${formatMoney(fromImage, currency)} - I used the ${w.what}. Tap Cancel and type it if that's wrong.`,
    };
  return { amount: fromImage, note: null };
}

function summary(
  r: ReceiptExtraction,
  w: Wording,
  draft: TransactionDraft,
  label: PaymentLabel | null,
  notes: string[],
): string {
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
    ...(label?.description ? [`For: ${label.description}`] : []),
    `${w.isScreenshot ? 'Amount' : 'Total'}: ${m(draft.amount)}`,
    `Date: ${formatDate(draft.date)}`,
    ...(r.reference ? [`Ref: ${r.reference}`] : []),
    ...(r.tax_amount ? [`Tax: ${m(r.tax_amount)}`] : []),
    ...(r.payment_method ? [`Paid by: ${r.payment_method.replace('_', ' ').toLowerCase()}`] : []),
    `Category: ${draft.categoryName}`,
    ...items,
    ...(notes.length ? ['', ...notes] : []),
    ...(r.confidence < LOW_CONFIDENCE ? ['', REPLY.hardToRead] : []),
    ...(!label?.description && w.isScreenshot ? ['', REPLY.labelTip] : []),
    '',
    w.type === 'INCOME' ? 'Record this income?' : 'Record this expense?',
  ].join('\n');
}

const confirmButtons = (stateId: string) => [
  { id: `cs:${stateId}:yes`, title: '✅ Record it' },
  { id: `cs:${stateId}:no`, title: '❌ Cancel' },
];

/** A pending receipt/screenshot confirmation with one draft - the only kind a label can update. */
export function isReceiptConfirmation(
  p: PendingState | null,
): p is PendingState & { payload: Extract<PendingState['payload'], { type: 'create_tx' }> } {
  return (
    p?.kind === 'AWAITING_CONFIRMATION' &&
    p.payload.type === 'create_tx' &&
    p.payload.source === 'RECEIPT' &&
    p.payload.drafts.length === 1
  );
}

/** Handles a text message as if the user had typed it (used when a photo's caption says it all). */
export type TextFallback = (ctx: Ctx, words: string) => Promise<OutboundMessage[]>;

/**
 * Receipt photos and payment screenshots: download -> dedupe by image hash ->
 * extract (AI provider) -> plausibility checks -> ask the user to confirm.
 * A caption ("ice cream") or a reply to the scan labels the payment.
 * Nothing is recorded until the user taps "Record it".
 */
export class ReceiptHandler {
  constructor(
    private readonly d: ConversationDeps,
    private readonly asText: TextFallback,
  ) {}

  async handle(ctx: Ctx): Promise<OutboundMessage[]> {
    const caption = ctx.message.textContent?.trim() || null;
    // "ice cream 120" on a photo that is not a bill: the caption alone is the transaction.
    const captionIsTransaction = caption !== null && findAmounts(caption).length > 0;
    if (!this.d.ai.supportsReceipts)
      return captionIsTransaction ? this.asText(ctx, caption) : [text(REPLY.textOnly)];
    if (!ctx.message.mediaId) return [text(REPLY.noMedia)];
    const dup = await this.alreadyRecorded(ctx, ctx.message.id);
    if (dup) return [text(dup)];

    const r = await this.extract(ctx, ctx.message.mediaId);
    if ((!r || !r.is_receipt) && captionIsTransaction) return this.asText(ctx, caption);
    if (!r) return [text(REPLY.unreadable)];
    if (!r.is_receipt) return [text(REPLY.notReceipt)];
    const w = wording(r);
    const label = caption ? parseLabel(caption, w.type, await this.categoryNames(ctx, w.type)) : null;

    const { amount, note: amountNote } = chooseAmount(r, label, w, ctx.user.currency);
    if (!amount) return [text(missingAmountReply(r, w))];
    const { date, note: dateNote } = receiptDate(r, ctx.today, w.what);
    const draft = await this.draft(ctx, r, w, { amount, date, label });
    const st = await this.d.state.set(ctx.user.id, 'CREATE_TRANSACTION', {
      type: 'create_tx',
      source: 'RECEIPT',
      drafts: [draft],
      reasons: ['receipt'],
      originMessageId: ctx.message.id,
    });
    const notes = [amountNote, dateNote].filter((n): n is string => n !== null);
    return [buttons(summary(r, w, draft, label, notes), confirmButtons(st.id))];
  }

  /**
   * "ice cream" sent while a scan waits for Yes/No: relabel the pending payment and ask again.
   * Returns null when the words carry no description or category (the caller handles them normally).
   */
  async relabel(ctx: Ctx, pending: PendingState, words: string): Promise<OutboundMessage[] | null> {
    if (!isReceiptConfirmation(pending)) return null;
    const draft = pending.payload.drafts[0]!;
    const kind = draft.type === 'INCOME' ? 'INCOME' : 'EXPENSE';
    const label = parseLabel(words, kind, await this.categoryNames(ctx, kind));
    if (!label.description && !label.categoryHint) return null;
    const cat = label.categoryHint
      ? await this.d.categories.resolve(ctx.user.id, label.categoryHint, kind)
      : null;
    const updated: TransactionDraft = {
      ...draft,
      description: (label.description ?? draft.description)?.slice(0, 120) ?? null,
      categoryId: cat?.id ?? draft.categoryId,
      categoryName: cat?.name ?? draft.categoryName,
    };
    const st = await this.d.state.set(ctx.user.id, 'CREATE_TRANSACTION', {
      ...pending.payload,
      drafts: [updated],
    });
    const party = draft.merchant ? [`${kind === 'INCOME' ? 'From' : 'Paid to'}: ${draft.merchant}`] : [];
    const body = [
      `🏷️ *Got it - ${updated.description ?? updated.categoryName}*`,
      '',
      ...party,
      `Amount: ${formatMoney(updated.amount, updated.currency)}`,
      `Date: ${formatDate(updated.date)}`,
      `Category: ${updated.categoryName}`,
      '',
      kind === 'INCOME' ? 'Record this income?' : 'Record this expense?',
    ].join('\n');
    return [buttons(body, confirmButtons(st.id))];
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

  private async categoryNames(ctx: Ctx, kind: 'INCOME' | 'EXPENSE'): Promise<string[]> {
    const names = await this.d.categories.names(ctx.user.id);
    return kind === 'INCOME' ? names.income : names.expense;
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

  private async draft(
    ctx: Ctx,
    r: ReceiptExtraction,
    w: Wording,
    chosen: { amount: string; date: Ymd; label: PaymentLabel | null },
  ): Promise<TransactionDraft> {
    const { user } = ctx;
    const resolve = (hint: string | null | undefined) =>
      hint ? this.d.categories.resolve(user.id, hint, w.type) : Promise.resolve(null);
    // The user's own words win over what the image suggests.
    const imageHint =
      r.category ?? guessCategory(`${r.merchant ?? ''} ${r.items.map((i) => i.name).join(' ')}`, w.type);
    const cat =
      (await resolve(chosen.label?.categoryHint)) ??
      (await resolve(imageHint)) ??
      (await this.d.categories.other(w.type));
    return {
      type: w.type,
      amount: toAmountString(chosen.amount),
      currency: r.currency ?? user.currency,
      categoryId: cat.id,
      categoryName: cat.name,
      description: (chosen.label?.description ?? receiptDescription(r, w.isScreenshot)).slice(0, 120),
      merchant: r.merchant?.slice(0, 80) ?? null,
      paymentMethod: r.payment_method,
      date: chosen.date,
      time: null,
      accountId: null,
      toAccountId: null,
      refundOfId: null,
    };
  }
}
