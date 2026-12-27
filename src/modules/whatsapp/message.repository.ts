import { Prisma, type WhatsAppMessage } from '../../generated/prisma/client.js';
import type { DatabaseClient } from '../../config/database.js';
import type { InboundMessage, OutboundMessage, StatusUpdate } from './whatsapp.types.js';

export type MessageRow = WhatsAppMessage;

/** Outbound status can only move forward (status webhooks may arrive out of order). */
const STATUS_RANK: Record<string, number> = {
  QUEUED: 0,
  ACCEPTED: 1,
  SENT: 2,
  DELIVERED: 3,
  READ: 4,
};

export class MessageRepository {
  constructor(private readonly db: DatabaseClient) {}

  /**
   * Idempotent insert keyed on Meta's message id.
   * @returns the row and whether it was newly created.
   */
  async insertInbound(msg: InboundMessage): Promise<{ row: MessageRow; created: boolean }> {
    const metadata: Record<string, string> = { rawType: msg.rawType };
    if (msg.reply) {
      metadata.replyId = msg.reply.id;
      metadata.replyTitle = msg.reply.title;
    }
    if (msg.profileName) metadata.profileName = msg.profileName;

    try {
      const row = await this.db.whatsAppMessage.create({
        data: {
          waMessageId: msg.waMessageId,
          peerWaId: msg.fromWaId,
          direction: 'INBOUND',
          type: msg.type,
          status: 'RECEIVED',
          textContent: msg.text ?? msg.media?.caption ?? null,
          mediaId: msg.media?.id ?? null,
          mediaMimeType: msg.media?.mimeType ?? null,
          mediaSha256: msg.media?.sha256 ?? null,
          contextWaMessageId: msg.contextWaMessageId ?? null,
          waTimestamp: msg.timestamp,
          metadata,
        },
      });
      return { row, created: true };
    } catch (err) {
      if (isUniqueViolation(err)) {
        const row = await this.db.whatsAppMessage.findUnique({ where: { waMessageId: msg.waMessageId } });
        if (row) return { row, created: false };
      }
      throw err;
    }
  }

  findByWaMessageId(waMessageId: string): Promise<MessageRow | null> {
    return this.db.whatsAppMessage.findUnique({ where: { waMessageId } });
  }

  findById(id: string): Promise<MessageRow | null> {
    return this.db.whatsAppMessage.findUnique({ where: { id } });
  }

  /**
   * Claim an inbound message for processing. Succeeds for RECEIVED and for
   * PROCESSING (a retry after a crashed/stalled attempt). Concurrency between
   * workers is prevented separately by the per-user lock.
   */
  async claimInbound(id: string): Promise<boolean> {
    const res = await this.db.whatsAppMessage.updateMany({
      where: { id, direction: 'INBOUND', status: { in: ['RECEIVED', 'PROCESSING'] } },
      data: { status: 'PROCESSING' },
    });
    return res.count === 1;
  }

  async finishInbound(
    id: string,
    status: 'PROCESSED' | 'IGNORED' | 'FAILED',
    error?: { code: string; message: string },
  ): Promise<void> {
    await this.db.whatsAppMessage.update({
      where: { id },
      data: { status, errorCode: error?.code ?? null, errorMessage: error?.message ?? null },
    });
  }

  async attachUser(id: string, userId: string): Promise<void> {
    await this.db.whatsAppMessage.update({ where: { id }, data: { userId } });
  }

  /**
   * Is there an older inbound message from the same sender that has not been
   * processed yet? Used to keep per-user processing in arrival order.
   * Messages stuck for longer than `staleAfterMs` do not block.
   */
  async hasEarlierPending(row: MessageRow, staleAfterMs: number): Promise<boolean> {
    if (!row.waTimestamp) return false;
    const count = await this.db.whatsAppMessage.count({
      where: {
        peerWaId: row.peerWaId,
        direction: 'INBOUND',
        status: { in: ['RECEIVED', 'PROCESSING'] },
        id: { not: row.id },
        createdAt: { gt: new Date(Date.now() - staleAfterMs) },
        OR: [
          { waTimestamp: { lt: row.waTimestamp } },
          { waTimestamp: row.waTimestamp, createdAt: { lt: row.createdAt } },
        ],
      },
    });
    return count > 0;
  }

  /** Inbound rows that were persisted but never picked up (e.g. enqueue failed). */
  findStaleReceived(olderThan: Date, limit: number): Promise<MessageRow[]> {
    return this.db.whatsAppMessage.findMany({
      where: { direction: 'INBOUND', status: 'RECEIVED', createdAt: { lt: olderThan } },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
  }

  createOutbound(params: {
    userId: string | null;
    to: string;
    message: OutboundMessage;
  }): Promise<MessageRow> {
    const { message } = params;
    const type =
      message.kind === 'text'
        ? 'TEXT'
        : message.kind === 'template'
          ? 'TEMPLATE'
          : message.kind === 'document'
            ? 'DOCUMENT'
            : 'INTERACTIVE';
    const textContent =
      message.kind === 'text' || message.kind === 'buttons' || message.kind === 'list'
        ? message.body
        : message.kind === 'document'
          ? (message.caption ?? null)
          : null;
    const metadata: Record<string, string> = { kind: message.kind };
    if (message.kind === 'template') metadata.template = message.name;
    if (message.kind === 'document') metadata.filename = message.filename;

    return this.db.whatsAppMessage.create({
      data: {
        userId: params.userId,
        peerWaId: params.to,
        direction: 'OUTBOUND',
        type,
        status: 'QUEUED',
        textContent,
        mediaId: message.kind === 'document' ? message.mediaId : null,
        metadata,
      },
    });
  }

  async markOutboundAccepted(id: string, waMessageId: string): Promise<void> {
    await this.db.whatsAppMessage.update({
      where: { id },
      data: { status: 'ACCEPTED', waMessageId, errorCode: null, errorMessage: null },
    });
  }

  async markOutboundFailed(id: string, code: string, message: string): Promise<void> {
    await this.db.whatsAppMessage.update({
      where: { id },
      data: { status: 'FAILED', errorCode: code.slice(0, 64), errorMessage: message.slice(0, 500) },
    });
  }

  /**
   * Apply a delivery status webhook. Returns 'not_found' when we don't (yet)
   * know the wamid - the caller retries, because the status can race the
   * send-call response that stores the wamid.
   */
  async applyStatus(update: StatusUpdate): Promise<'updated' | 'stale' | 'not_found'> {
    const row = await this.db.whatsAppMessage.findUnique({ where: { waMessageId: update.waMessageId } });
    if (!row || row.direction !== 'OUTBOUND') return 'not_found';

    if (update.status !== 'FAILED') {
      const current = STATUS_RANK[row.status] ?? -1;
      const next = STATUS_RANK[update.status] ?? -1;
      if (row.status === 'FAILED' || next <= current) return 'stale';
    }

    await this.db.whatsAppMessage.update({
      where: { id: row.id },
      data: {
        status: update.status,
        waTimestamp: update.timestamp,
        ...(update.status === 'FAILED' && {
          errorCode: update.errorCode?.slice(0, 64) ?? 'UNKNOWN',
          errorMessage: update.errorMessage?.slice(0, 500) ?? null,
        }),
      },
    });
    return 'updated';
  }
}

export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}
