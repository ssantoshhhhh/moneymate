import { JOB_OPTIONS, jobIds, type Queues } from '../../jobs/queues.js';
import type { Logger } from '../../shared/utils/logger.js';
import type { MessageRepository } from './message.repository.js';
import { parseWebhook } from './webhook.schema.js';

export interface IngestResult {
  recognised: boolean;
  messages: { received: number; new: number; requeued: number };
  statuses: number;
}

/**
 * API-side webhook handling. Deliberately thin: persist (dedupe) and enqueue,
 * then let Meta have its 200. Any exception here bubbles up as a 5xx so Meta
 * redelivers - which is safe because every step is idempotent.
 */
export class WebhookService {
  constructor(
    private readonly messages: MessageRepository,
    private readonly queues: Pick<Queues, 'inbound' | 'status'>,
    private readonly logger: Logger,
    private readonly expectedPhoneNumberId: string | undefined,
  ) {}

  async ingest(body: unknown): Promise<IngestResult> {
    const parsed = parseWebhook(body, this.expectedPhoneNumberId);
    const result: IngestResult = {
      recognised: parsed !== null,
      messages: { received: 0, new: 0, requeued: 0 },
      statuses: 0,
    };
    if (!parsed) {
      this.logger.warn('webhook body is not a whatsapp_business_account event - ignored');
      return result;
    }
    if (parsed.skipped.length > 0) this.logger.warn({ skipped: parsed.skipped }, 'webhook items skipped');

    for (const msg of parsed.messages) {
      result.messages.received += 1;
      const { row, created } = await this.messages.insertInbound(msg);
      // A redelivered message whose first enqueue failed is still RECEIVED:
      // enqueue again (the deterministic jobId de-duplicates pending jobs).
      if (created || row.status === 'RECEIVED') {
        await this.queues.inbound.add(
          'process',
          { messageId: row.id },
          { ...JOB_OPTIONS.inbound, jobId: jobIds.inbound(row.id) },
        );
        if (created) result.messages.new += 1;
        else result.messages.requeued += 1;
      }
    }

    for (const st of parsed.statuses) {
      result.statuses += 1;
      await this.queues.status.add(
        'apply',
        { ...st, timestamp: st.timestamp.toISOString() },
        { ...JOB_OPTIONS.status, jobId: jobIds.status(st.waMessageId, st.status) },
      );
    }

    this.logger.info({ messages: result.messages, statuses: result.statuses }, 'webhook ingested');
    return result;
  }
}
