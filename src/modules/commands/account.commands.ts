import { formatMoney, toAmountString } from '../../shared/utils/money.js';
import { parseAccountType } from '../accounts/account.service.js';
import { text } from '../conversation/deps.js';
import type { CommandSpec } from './command.types.js';

const ACCOUNT_TYPES_HINT = 'Types: cash, bank, savings, credit, wallet';
/** "<type> <name> [balance]", e.g. "bank HDFC 25,000". */
const ADD_ACCOUNT = /^(\w+)\s+(.+?)(?:\s+(-?[\d,]+(?:\.\d{1,2})?))?$/;
const CATEGORY_KIND_SUFFIX = /\s+(income|expense)$/i;

/** Accounts and custom categories. */
export const accountCommands: CommandSpec[] = [
  {
    names: ['accounts'],
    run: async ({ ctx, deps, intents }) => {
      if ((await deps.accounts.list(ctx.user.id)).length > 0) return intents.balance(ctx);
      return [
        text(
          `No accounts yet. Add one with its current balance:\n/addaccount bank HDFC 25000\n/addaccount cash Wallet 1500\n${ACCOUNT_TYPES_HINT}`,
        ),
      ];
    },
  },
  {
    names: ['addaccount'],
    run: async ({ ctx, args, deps }) => {
      const u = ctx.user;
      const m = ADD_ACCOUNT.exec(args);
      const type = m ? parseAccountType(m[1]!) : null;
      if (!m || !type)
        return [
          text(
            `Usage: /addaccount <type> <name> [current balance]\nExample: /addaccount bank HDFC 25000\n${ACCOUNT_TYPES_HINT}`,
          ),
        ];
      const opening = m[3] ? toAmountString(m[3].replace(/,/g, '')) : undefined;
      const a = await deps.accounts.create(u.id, {
        name: m[2]!,
        type,
        currency: u.currency,
        ...(opening !== undefined && { openingBalance: opening, openingBalanceDate: ctx.today }),
      });
      const balance = opening
        ? ` with balance ${formatMoney(opening, u.currency)} as of today`
        : " (no opening balance, so I can't show its balance)";
      return [text(`🏦 Account added: *${a.name}* (${type.toLowerCase().replace('_', ' ')})${balance}.`)];
    },
  },
  {
    names: ['addcategory'],
    run: async ({ ctx, args, deps }) => {
      const income = /\s+income$/i.test(args);
      const name = args.replace(CATEGORY_KIND_SUFFIX, '').trim();
      if (!name) return [text('Usage: /addcategory Pets  (add "income" at the end for an income category)')];
      const c = await deps.categories.create(ctx.user.id, name, income ? 'INCOME' : 'EXPENSE');
      return [text(`🏷️ Added ${income ? 'income' : 'expense'} category *${c.name}*.`)];
    },
  },
];
