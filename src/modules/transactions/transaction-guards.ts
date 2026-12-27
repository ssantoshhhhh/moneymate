import { isAmountInText } from '../../shared/utils/amounts.js';
import { findDateInText } from '../../shared/utils/date-phrases.js';
import { addDays, isValidYmd, type Ymd } from '../../shared/utils/dates.js';
import { money, toAmountString, type MoneyValue } from '../../shared/utils/money.js';
import type { AccountService } from '../accounts/account.service.js';
import type { AiInterpretation, AiTransaction } from '../ai/ai.contract.js';
import { guessCategory } from '../categories/category-keywords.js';
import type { CategoryService } from '../categories/category.service.js';
import type { TransactionDraft, TransactionService } from './transaction.service.js';

export const LIMITS = {
  /** Amounts above this need explicit confirmation. */
  confirmAbove: money('1000000'),
  /** Hard maximum accepted per transaction. */
  max: money('1000000000'),
  minConfidence: 0.7,
  maxPastDays: 366,
};

export type ConfirmReason =
  | 'person'
  | 'low_confidence'
  | 'large_amount'
  | 'future_date'
  | 'old_date'
  | 'possible_duplicate'
  | 'voice'
  | 'model_requested'
  | 'category_guessed'
  | 'transfer_untracked';

export type TransactionPlan =
  | { kind: 'clarify'; question: string; missing: string[] }
  | { kind: 'ready'; drafts: TransactionDraft[]; confirm: ConfirmReason[]; notes: string[] };

export interface GuardContext {
  userId: string;
  today: Ymd;
  currency: string;
  /** Exact text the amounts must come from (message, or original + answer, or transcript). */
  sourceText: string;
  source: 'TEXT' | 'VOICE';
}

/**
 * Turns a schema-valid AI interpretation into executable drafts, or a
 * clarification question. The rules here are the backend's guarantee that no
 * amount, date or category is invented.
 */
export class TransactionGuards {
  constructor(
    private readonly categories: CategoryService,
    private readonly accounts: AccountService,
    private readonly transactions: TransactionService,
  ) {}

  async plan(ai: AiInterpretation, ctx: GuardContext): Promise<TransactionPlan> {
    if (ai.transactions.length === 0)
      return clarify(
        ai.clarification_question ?? 'What would you like to record? For example: "Spent 200 on lunch".',
        'transaction',
      );

    const drafts: TransactionDraft[] = [];
    const confirm = new Set<ConfirmReason>(initialReasons(ai, ctx));
    const notes: string[] = [];

    for (const tx of ai.transactions) {
      // Amount: must exist and be derivable from the user's own words.
      const amount = checkAmount(tx, ai, ctx);
      if (isClarify(amount)) return amount;
      if (amount.gt(LIMITS.confirmAbove)) confirm.add('large_amount');

      if (!tx.type)
        return clarify(
          ai.clarification_question ??
            `Was ₹${toAmountString(amount).replace(/\.00$/, '')} money you spent or money you received?`,
          'type',
        );

      const date = resolveDate(tx, ctx);
      if (isClarify(date)) return date;
      if (date > ctx.today) confirm.add('future_date');
      if (date < addDays(ctx.today, -LIMITS.maxPastDays)) confirm.add('old_date');

      const category = tx.type === 'TRANSFER' ? null : await this.resolveCategory(tx, tx.type, ctx.userId);
      if (category?.fallback) notes.push('category_other');
      if (tx.counterparty_is_person && (tx.type === 'INCOME' || tx.type === 'EXPENSE')) confirm.add('person');

      const accounts = await this.resolveAccounts(tx, ctx.userId);
      if (accounts.untracked) {
        confirm.add('transfer_untracked');
        notes.push('transfer_untracked');
      }

      const draft: TransactionDraft = {
        type: tx.type,
        amount: toAmountString(amount),
        currency: tx.currency ?? ctx.currency,
        categoryId: category?.id ?? null,
        categoryName: category?.name ?? null,
        description: clean(tx.description) ?? category?.name ?? null,
        merchant: clean(tx.merchant),
        paymentMethod: tx.payment_method,
        date,
        time: null,
        accountId: accounts.accountId,
        toAccountId: accounts.toAccountId,
        refundOfId: null,
      };
      if (draft.currency !== ctx.currency) notes.push('foreign_currency');
      if ((await this.transactions.nearDuplicates(ctx.userId, draft)) > 0) confirm.add('possible_duplicate');
      drafts.push(draft);
    }

    return { kind: 'ready', drafts, confirm: [...confirm], notes };
  }

  /** The named category, else one guessed from the description, else "Other" (flagged). */
  private async resolveCategory(
    tx: AiTransaction,
    type: 'INCOME' | 'EXPENSE' | 'REFUND',
    userId: string,
  ): Promise<{ id: string; name: string; fallback: boolean }> {
    const kind = type === 'INCOME' ? 'INCOME' : 'EXPENSE';
    const named = await this.categories.resolve(userId, tx.category, kind);
    if (named) return { ...named, fallback: false };
    const hint = guessCategory(`${tx.description ?? ''} ${tx.merchant ?? ''}`, kind);
    const guessed = hint ? await this.categories.resolve(userId, hint, kind) : null;
    if (guessed) return { ...guessed, fallback: false };
    return { ...(await this.categories.other(kind)), fallback: true };
  }

  /** Transfers need a known destination (else "untracked"); other types may name a source account. */
  private async resolveAccounts(
    tx: AiTransaction,
    userId: string,
  ): Promise<{ accountId: string | null; toAccountId: string | null; untracked: boolean }> {
    if (tx.type !== 'TRANSFER') {
      const accountId = tx.from_account
        ? ((await this.accounts.resolve(userId, tx.from_account))?.id ?? null)
        : null;
      return { accountId, toAccountId: null, untracked: false };
    }
    const to = await this.accounts.resolve(userId, tx.to_account);
    const from =
      (await this.accounts.resolve(userId, tx.from_account)) ?? (await this.accounts.findDefault(userId));
    const toAccountId = to?.id ?? null;
    return { accountId: from && from.id !== toAccountId ? from.id : null, toAccountId, untracked: !to };
  }
}

type Clarification = Extract<TransactionPlan, { kind: 'clarify' }>;

function clarify(question: string, missing: string): Clarification {
  return { kind: 'clarify', question, missing: [missing] };
}

function isClarify(x: unknown): x is Clarification {
  return typeof x === 'object' && x !== null && (x as { kind?: unknown }).kind === 'clarify';
}

function initialReasons(ai: AiInterpretation, ctx: GuardContext): ConfirmReason[] {
  const reasons: ConfirmReason[] = [];
  if (ctx.source === 'VOICE') reasons.push('voice');
  if (ai.requires_confirmation) reasons.push('model_requested');
  if (ai.confidence < LIMITS.minConfidence) reasons.push('low_confidence');
  return reasons;
}

/** A positive, in-range amount that appears in the user's own text - or a question. */
function checkAmount(tx: AiTransaction, ai: AiInterpretation, ctx: GuardContext): MoneyValue | Clarification {
  if (!tx.amount)
    return clarify(ai.clarification_question ?? howMuchQuestion(tx.description, tx.type), 'amount');
  const amount = money(tx.amount);
  if (amount.lte(0) || amount.gt(LIMITS.max))
    return clarify('That amount looks invalid. How much was it exactly?', 'amount');
  if (!isAmountInText(amount, ctx.sourceText))
    return clarify(
      `I couldn't find the amount in your message${tx.description ? ` for ${tx.description.toLowerCase()}` : ''}. How much was it?`,
      'amount',
    );
  return amount;
}

/** Deterministic resolution of the date phrase wins over the model's date. */
function resolveDate(tx: AiTransaction, ctx: GuardContext): Ymd | Clarification {
  if (tx.date_text) {
    const resolved = findDateInText(tx.date_text, ctx.today)?.date;
    if (resolved) return resolved;
    if (tx.date && isValidYmd(tx.date)) return tx.date;
    return clarify(`Which date do you mean by "${tx.date_text}"? (e.g. 25-12-2026)`, 'date');
  }
  if (tx.date && isValidYmd(tx.date) && tx.date !== ctx.today) {
    // A date without a quoted phrase is only accepted if the text really
    // contains a date expression that agrees.
    return findDateInText(ctx.sourceText, ctx.today)?.date ?? ctx.today;
  }
  return ctx.today;
}

function clean(s: string | null): string | null {
  const v = s?.replace(/[*_~`]/g, '').trim();
  return v ? v.slice(0, 120) : null;
}

function howMuchQuestion(description: string | null, type: string | null): string {
  const verb = type === 'INCOME' ? 'receive' : 'spend';
  return `How much did you ${verb}${description ? ` on ${description.toLowerCase()}` : ''}?`;
}
