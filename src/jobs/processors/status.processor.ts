import type { Job } from 'bullmq';
import type { MessageRepository } from '../../modules/whatsapp/message.repository.js';
import { OUTSIDE_WINDOW_CODE } from '../../modules/whatsapp/whatsapp.provider.js';
import type { Logger } from '../../shared/utils/logger.js';
import type { StatusJobData } from '../queues.js';
import type { OutboundListener } from './outbound.processor.js';

export class StatusNotFoundYetError extends Error {
  constructor() {
    super('outbound message for status not found (yet)');
    this.name = 'StatusNotFoundYetError';
  }
}

/** Applies sent/delivered/read/failed webhooks to outbound message rows. */
export class StatusProcessor {
  constructor(
    private readonly messages: MessageRepository,
    private readonly logger: Logger,
    private readonly listener?: OutboundListener,
  ) {}

  async process(job: Job<StatusJobData>): Promise<'updated' | 'stale' | 'unknown'> {
    const result = await this.messages.applyStatus({ ...job.data, timestamp: new Date(job.data.timestamp) });

    if (result === 'not_found') {
      // The status webhook can overtake the send-call response that stores the
      // wamid. Retry a few times, then give up quietly (e.g. messages sent from
      // the Meta dashboard are unknown to us).
      const attempts = job.opts.attempts ?? 1;
      if (job.attemptsMade + 1 < attempts) throw new StatusNotFoundYetError();
      this.logger.info({ status: job.data.status }, 'status for unknown message ignored');
      return 'unknown';
    }

    if (result === 'updated' && this.listener) {
      const row = await this.messages.findByWaMessageId(job.data.waMessageId);
      if (row) await this.listener.onOutbound(row.id, job.data.status);
    }
    if (job.data.status === 'FAILED') {
      this.logger.warn(
        { errorCode: job.data.errorCode, outsideWindow: job.data.errorCode === OUTSIDE_WINDOW_CODE },
        'outbound message delivery failed',
      );
    }
    return result;
  }
}
