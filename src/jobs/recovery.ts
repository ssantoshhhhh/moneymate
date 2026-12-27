import type { MessageRepository } from '../modules/whatsapp/message.repository.js';
import type { Logger } from '../shared/utils/logger.js';
import { JOB_OPTIONS, jobIds, type Queues } from './queues.js';

/**
 * Safety net for messages that were persisted but never processed (e.g. Redis
 * was briefly unreachable after the DB insert, or the job failed before it
 * could claim the row). Re-enqueues or retries them.
 */
export class InboundRecovery {
  constructor(
    private readonly messages: MessageRepository,
    private readonly queues: Pick<Queues, 'inbound'>,
    private readonly logger: Logger,
    private readonly minAgeMs = 60_000,
  ) {}

  async run(): Promise<number> {
    const stale = await this.messages.findStaleReceived(new Date(Date.now() - this.minAgeMs), 100);
    let recovered = 0;
    for (const row of stale) {
      const jobId = jobIds.inbound(row.id);
      const job = await this.queues.inbound.getJob(jobId);
      if (!job) {
        await this.queues.inbound.add('process', { messageId: row.id }, { ...JOB_OPTIONS.inbound, jobId });
        recovered += 1;
      } else if (await job.isFailed()) {
        await job.retry('failed');
        recovered += 1;
      }
      // waiting / delayed / active jobs are left alone.
    }
    if (recovered > 0) this.logger.warn({ recovered }, 'recovered unprocessed inbound messages');
    return recovered;
  }
}
