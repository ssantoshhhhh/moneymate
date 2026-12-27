import { isAmountInText } from '../../shared/utils/amounts.js';
import { findDateInText } from '../../shared/utils/date-phrases.js';
import { addDays, isValidYmd, type Ymd } from '../../shared/utils/dates.js';
import { money, toAmountString } from '../../shared/utils/money.js';
import type { AccountService } from '../accounts/account.service.js';
import type { AiInterpretation } from '../ai/ai.contract.js';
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
    if (ai.transactions.length === 0) {
      return {
        kind: 'clarify',
        question:
          ai.clarification_question ?? 'What would you like to record? For example: "Spent 200 on lunch".',
        missing: ['transaction'],
      };
    }

    const drafts: TransactionDraft[] = [];
    const confirm = new Set<ConfirmReason>();
    const notes: string[] = [];
    if (ctx.source === 'VOICE') confirm.add('voice');
    if (ai.requires_confirmation) confirm.add('model_requested');
    if (ai.confidence < LIMITS.minConfidence) confirm.add('low_confidence');

    for (const tx of ai.transactions) {
      // ---- Amount: must exist and be derivable from the user's own words.
      if (!tx.amount) {
        return {
          kind: 'clarify',
          question: ai.clarification_question ?? howMuchQuestion(tx.description, tx.type),
          missing: ['amount'],
        };
      }
      const amount = money(tx.amount);
      if (amount.lte(0) || amount.gt(LIMITS.max)) {
        return {
          kind: 'clarify',
          question: 'That amount looks invalid. How much was it exactly?',
          missing: ['amount'],
        };
      }
      if (!isAmountInText(amount, ctx.sourceText)) {
        return {
          kind: 'clarify',
          question: `I couldn't find the amount in your message${tx.description ? ` for ${tx.description.toLowerCase()}` : ''}. How much was it?`,
          missing: ['amount'],
        };
      }
      if (amount.gt(LIMITS.confirmAbove)) confirm.add('large_amount');

      // ---- Type
      if (!tx.type) {
        return {
          kind: 'clarify',
          question:
            ai.clarification_question ??
            `Was ₹${toAmountString(amount).replace(/\.00$/, '')} money you spent or money you received?`,
          missing: ['type'],
        };
      }

      // ---- Date: deterministic resolution of the phrase wins over the model's.
      let date = ctx.today;
      if (tx.date_text) {
        const resolved = findDateInText(tx.date_text, ctx.today)?.date;
        if (resolved) date = resolved;
        else if (tx.date && isValidYmd(tx.date)) date = tx.date;
        else
          return {
            kind: 'clarify',
            question: `Which date do you mean by "${tx.date_text}"? (e.g. 25-12-2026)`,
            missing: ['date'],
          };
      } else if (tx.date && isValidYmd(tx.date) && tx.date !== ctx.today) {
        // Model resolved a date without quoting a phrase: only accept it if
        // the text really contains a date expression that agrees.
        const inText = findDateInText(ctx.sourceText, ctx.today)?.date;
        date = inText ?? ctx.today;
      }
      if (date > ctx.today) confirm.add('future_date');
      if (date < addDays(ctx.today, -LIMITS.maxPastDays)) confirm.add('old_date');

      // ---- Category
      let categoryId: string | null = null;
      let categoryName: string | null = null;
      if (tx.type !== 'TRANSFER') {
        const kind = tx.type === 'INCOME' ? 'INCOME' : 'EXPENSE';
        let cat = await this.categories.resolve(ctx.userId, tx.category, kind);
        if (!cat) {
          const hint = guessCategory(`${tx.description ?? ''} ${tx.merchant ?? ''}`, kind);
          cat = hint ? await this.categories.resolve(ctx.userId, hint, kind) : null;
        }
        if (!cat) {
          cat = await this.categories.other(kind);
          notes.push('category_other');
        }
        categoryId = cat.id;
        categoryName = cat.name;
      }

      if (tx.counterparty_is_person && (tx.type === 'INCOME' || tx.type === 'EXPENSE')) confirm.add('person');

      // ---- Accounts
      let accountId: string | null = null;
      let toAccountId: string | null = null;
      if (tx.type === 'TRANSFER') {
        const to = await this.accounts.resolve(ctx.userId, tx.to_account);
        const from =
          (await this.accounts.resolve(ctx.userId, tx.from_account)) ??
          (await this.accounts.findDefault(ctx.userId));
        toAccountId = to?.id ?? null;
        accountId = from && from.id !== toAccountId ? from.id : null;
        if (!to) {
          confirm.add('transfer_untracked');
          notes.push('transfer_untracked');
        }
      } else if (tx.from_account) {
        accountId = (await this.accounts.resolve(ctx.userId, tx.from_account))?.id ?? null;
      }

      const draft: TransactionDraft = {
        type: tx.type,
        amount: toAmountString(amount),
        currency: tx.currency ?? ctx.currency,
        categoryId,
        categoryName,
        description: clean(tx.description) ?? categoryName,
        merchant: clean(tx.merchant),
        paymentMethod: tx.payment_method,
        date,
        time: null,
        accountId,
        toAccountId,
        refundOfId: null,
      };
      if (draft.currency !== ctx.currency) notes.push('foreign_currency');

      if ((await this.transactions.nearDuplicates(ctx.userId, draft)) > 0) confirm.add('possible_duplicate');
      drafts.push(draft);
    }

    return { kind: 'ready', drafts, confirm: [...confirm], notes };
  }
}

function clean(s: string | null): string | null {
  const v = s?.replace(/[*_~`]/g, '').trim();
  return v ? v.slice(0, 120) : null;
}

function howMuchQuestion(description: string | null, type: string | null): string {
  const verb = type === 'INCOME' ? 'receive' : 'spend';
  return `How much did you ${verb}${description ? ` on ${description.toLowerCase()}` : ''}?`;
}
