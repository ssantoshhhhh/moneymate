import type { DatabaseClient } from '../../config/database.js';
import type { Prisma } from '../../generated/prisma/client.js';
import type { CreateRecurringInput } from '../recurring/recurring.service.js';
import type { TransactionDraft } from '../transactions/transaction.service.js';

export const STATE_TTL_MS = 15 * 60_000;
export const PAYLOAD_VERSION = 2;

export type PendingPayload =
  | {
      type: 'create_tx';
      source: 'TEXT' | 'VOICE' | 'RECEIPT';
      drafts: TransactionDraft[];
      reasons: string[];
      originMessageId: string;
    }
  | { type: 'clarify'; source: 'TEXT' | 'VOICE'; text: string; question: string; intent: string }
  | { type: 'delete_tx'; ids: string[]; summary: string }
  | { type: 'create_recurring'; input: CreateRecurringInput; summary: string }
  | { type: 'delete_account' };

export interface PendingState {
  id: string;
  intent: string;
  kind: 'AWAITING_CONFIRMATION' | 'AWAITING_CLARIFICATION';
  payload: PendingPayload;
  expiresAt: Date;
}

/** One pending question per user; expires after 15 minutes. */
export class ConversationStateService {
  constructor(private readonly db: DatabaseClient) {}

  async get(userId: string): Promise<PendingState | null> {
    const row = await this.db.conversationState.findUnique({ where: { userId } });
    if (!row) return null;
    if (row.expiresAt.getTime() < Date.now() || row.payloadVersion !== PAYLOAD_VERSION) {
      await this.db.conversationState.deleteMany({ where: { id: row.id } });
      return null;
    }
    return {
      id: row.id,
      intent: row.intent,
      kind: row.kind,
      payload: row.payload as unknown as PendingPayload,
      expiresAt: row.expiresAt,
    };
  }

  async set(userId: string, intent: string, payload: PendingPayload): Promise<PendingState> {
    const kind = payload.type === 'clarify' ? 'AWAITING_CLARIFICATION' : 'AWAITING_CONFIRMATION';
    const expiresAt = new Date(Date.now() + STATE_TTL_MS);
    const data = {
      kind,
      intent,
      payload: payload as unknown as Prisma.InputJsonValue,
      payloadVersion: PAYLOAD_VERSION,
      expiresAt,
    } as const;
    const row = await this.db.conversationState.upsert({
      where: { userId },
      create: { userId, ...data },
      update: data,
    });
    return { id: row.id, intent, kind, payload, expiresAt };
  }

  async clear(userId: string, id?: string): Promise<void> {
    await this.db.conversationState.deleteMany({ where: { userId, ...(id && { id }) } });
  }
}
