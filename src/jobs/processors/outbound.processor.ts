import { UnrecoverableError, type Job } from 'bullmq';
import type { MessageRepository } from '../../modules/whatsapp/message.repository.js';
import { WhatsAppApiError, type WhatsAppProvider } from '../../modules/whatsapp/whatsapp.provider.js';
import type { Logger } from '../../shared/utils/logger.js';
import type { OutboundJobData } from '../queues.js';

export type OutboundOutcome = 'sent' | 'already_sent' | 'missing';

/** Notified about outbound lifecycle events (e.g. report delivery tracking). */
export interface OutboundListener {
  onOutbound(messageId: string, event: 'ACCEPTED' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED'): Promise<void>;
}

/**
 * Sends one queued outbound message through the provider.
 * - Success is recorded only when the API returns a wamid (ACCEPTED).
 * - Non-retryable API errors fail immediately; transient ones retry with
 *   backoff and are marked FAILED after the last attempt.
 */
export class OutboundProcessor {
  constructor(
    private readonly messages: MessageRepository,
    private readonly provider: WhatsAppProvider,
    private readonly logger: Logger,
    private readonly listener?: OutboundListener,
  ) {}

  async process(job: Job<OutboundJobData>): Promise<OutboundOutcome> {
    const row = await this.messages.findById(job.data.messageId);
    if (!row) return 'missing';
    if (row.status !== 'QUEUED') return 'already_sent';

    try {
      const { waMessageId } = await this.provider.send(job.data.to, job.data.message);
      await this.messages.markOutboundAccepted(row.id, waMessageId);
      await this.listener?.onOutbound(row.id, 'ACCEPTED');
      this.logger.info({ messageId: row.id, kind: job.data.message.kind }, 'outbound message accepted');
      return 'sent';
    } catch (err) {
      const apiErr =
        err instanceof WhatsAppApiError
          ? err
          : new WhatsAppApiError(
              err instanceof Error ? err.message : 'unknown error',
              undefined,
              'INTERNAL',
              true,
            );
      const attempts = job.opts.attempts ?? 1;
      const isLastAttempt = job.attemptsMade + 1 >= attempts;

      this.logger.warn(
        {
          messageId: row.id,
          code: apiErr.code,
          httpStatus: apiErr.httpStatus,
          retryable: apiErr.retryable,
          attempt: job.attemptsMade + 1,
          attempts,
        },
        'outbound send failed',
      );

      if (!apiErr.retryable || isLastAttempt) {
        await this.messages.markOutboundFailed(row.id, apiErr.code ?? 'UNKNOWN', apiErr.message);
        await this.listener?.onOutbound(row.id, 'FAILED');
      }
      if (!apiErr.retryable) throw new UnrecoverableError(apiErr.message);
      throw apiErr;
    }
  }
}
