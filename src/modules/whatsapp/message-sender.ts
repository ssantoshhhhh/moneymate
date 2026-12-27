import type { DatabaseClient } from '../../config/database.js';
import { JOB_OPTIONS, jobIds, type Queues } from '../../jobs/queues.js';
import type { Logger } from '../../shared/utils/logger.js';
import type { MessageRepository } from './message.repository.js';
import type { OutboundMessage } from './whatsapp.types.js';

export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface Recipient {
  id: string;
  waId: string;
  lastInboundAt: Date | null;
}

export interface SendOptions {
  /** Idempotency for replies: (inbound message id, position of the reply). */
  replyTo?: { inboundId: string; seq: number };
  /** Approved template to use when the 24h window is closed. */
  templateFallback?: Extract<OutboundMessage, { kind: 'template' }>;
}

export type SendOutcome =
  | { status: 'queued'; messageId: string }
  | { status: 'duplicate'; messageId: string }
  | { status: 'blocked_outside_window'; messageId: string };

/**
 * Single entry point for every outbound WhatsApp message.
 *
 * - Persists an outbound row (QUEUED) before anything is sent.
 * - Enforces the WhatsApp 24h customer-service window: outside it only
 *   templates may be sent; otherwise the attempt is recorded as FAILED with
 *   OUTSIDE_WINDOW (never silently dropped, never sent in violation).
 * - Hands the actual API call to the outbound queue (retries, rate limit).
 */
export class MessageSender {
  constructor(
    private readonly db: DatabaseClient,
    private readonly messages: MessageRepository,
    private readonly queues: Pick<Queues, 'outbound'>,
    private readonly logger: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  isWindowOpen(recipient: Recipient): boolean {
    return (
      recipient.lastInboundAt !== null && this.now() - recipient.lastInboundAt.getTime() < SERVICE_WINDOW_MS
    );
  }

  async send(
    recipient: Recipient,
    message: OutboundMessage,
    options: SendOptions = {},
  ): Promise<SendOutcome> {
    if (options.replyTo) {
      const existing = await this.findReply(options.replyTo.inboundId, options.replyTo.seq);
      if (existing) return { status: 'duplicate', messageId: existing };
    }

    let toSend = message;
    if (message.kind !== 'template' && !this.isWindowOpen(recipient)) {
      if (!options.templateFallback) {
        const row = await this.messages.createOutbound({ userId: recipient.id, to: recipient.waId, message });
        await this.messages.markOutboundFailed(row.id, 'OUTSIDE_WINDOW', 'customer service window closed');
        this.logger.warn({ messageId: row.id, kind: message.kind }, 'outbound blocked: 24h window closed');
        return { status: 'blocked_outside_window', messageId: row.id };
      }
      toSend = options.templateFallback;
    }

    const row = await this.messages.createOutbound({
      userId: recipient.id,
      to: recipient.waId,
      message: toSend,
    });
    if (options.replyTo) {
      await this.db.whatsAppMessage.update({
        where: { id: row.id },
        data: {
          metadata: {
            ...(row.metadata as Record<string, string>),
            replyTo: options.replyTo.inboundId,
            replySeq: String(options.replyTo.seq),
          },
        },
      });
    }

    await this.queues.outbound.add(
      'send',
      { messageId: row.id, to: recipient.waId, message: toSend },
      { ...JOB_OPTIONS.outbound, jobId: jobIds.outbound(row.id) },
    );
    return { status: 'queued', messageId: row.id };
  }

  private async findReply(inboundId: string, seq: number): Promise<string | null> {
    const row = await this.db.whatsAppMessage.findFirst({
      where: {
        direction: 'OUTBOUND',
        AND: [
          { metadata: { path: ['replyTo'], equals: inboundId } },
          { metadata: { path: ['replySeq'], equals: String(seq) } },
        ],
      },
      select: { id: true },
    });
    return row?.id ?? null;
  }
}
