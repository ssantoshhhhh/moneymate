import type { DatabaseClient } from '../../config/database.js';
import type { Account, AccountType } from '../../generated/prisma/client.js';
import { ConflictError, ValidationError } from '../../shared/errors/app-error.js';
import { toDbDate, type Ymd } from '../../shared/utils/dates.js';

export type AccountRecord = Account;

const TYPE_WORDS: Record<string, AccountType> = {
  cash: 'CASH',
  wallet: 'WALLET',
  bank: 'BANK',
  savings: 'SAVINGS',
  saving: 'SAVINGS',
  credit: 'CREDIT_CARD',
  card: 'CREDIT_CARD',
  creditcard: 'CREDIT_CARD',
};

export function parseAccountType(word: string): AccountType | null {
  return TYPE_WORDS[word.toLowerCase().replace(/[^a-z]/g, '')] ?? null;
}

export class AccountService {
  constructor(private readonly db: DatabaseClient) {}

  list(userId: string): Promise<AccountRecord[]> {
    return this.db.account.findMany({
      where: { userId, isArchived: false },
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
    });
  }

  async findDefault(userId: string): Promise<AccountRecord | null> {
    return this.db.account.findFirst({ where: { userId, isDefault: true, isArchived: false } });
  }

  /** Fuzzy match: exact name, then name contains word, then account type word ("savings"). */
  async resolve(userId: string, text: string | null | undefined): Promise<AccountRecord | null> {
    if (!text) return null;
    const accounts = await this.list(userId);
    const q = text
      .trim()
      .toLowerCase()
      .replace(/\s+(account|a\/c)$/, '');
    return (
      accounts.find((a) => a.name.toLowerCase() === q) ??
      accounts.find((a) => a.name.toLowerCase().includes(q) || q.includes(a.name.toLowerCase())) ??
      accounts.find((a) => a.type === parseAccountType(q)) ??
      null
    );
  }

  async create(
    userId: string,
    input: {
      name: string;
      type: AccountType;
      currency: string;
      openingBalance?: string;
      openingBalanceDate?: Ymd;
    },
  ): Promise<AccountRecord> {
    const name = input.name.trim().replace(/\s+/g, ' ');
    if (!/^[\p{L}\p{N} &'.-]{2,40}$/u.test(name))
      throw new ValidationError('Account names must be 2-40 characters.');
    const existing = await this.db.account.findFirst({
      where: { userId, name: { equals: name, mode: 'insensitive' } },
    });
    if (existing) throw new ConflictError(`You already have an account called "${existing.name}".`);
    const hasDefault = Boolean(await this.findDefault(userId));
    return this.db.$transaction(async (tx) => {
      const a = await tx.account.create({
        data: {
          userId,
          name,
          type: input.type,
          currency: input.currency,
          isDefault: !hasDefault,
          ...(input.openingBalance !== undefined && {
            openingBalance: input.openingBalance,
            openingBalanceDate: toDbDate(input.openingBalanceDate!),
          }),
        },
      });
      await tx.auditLog.create({
        data: {
          userId,
          actor: 'USER',
          action: 'CREATE',
          entityType: 'Account',
          entityId: a.id,
          after: { name: a.name, type: a.type, openingBalance: input.openingBalance ?? null },
        },
      });
      return a;
    });
  }
}
