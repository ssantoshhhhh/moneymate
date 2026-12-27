import { Queue, type ConnectionOptions, type JobsOptions } from 'bullmq';
import type { OutboundMessage, StatusUpdate } from '../modules/whatsapp/whatsapp.types.js';

export const QUEUE_NAMES = {
  inbound: 'whatsapp-inbound',
  outbound: 'whatsapp-outbound',
  status: 'whatsapp-status',
  reports: 'reports',
  scheduler: 'scheduler',
} as const;

export interface ReportJobData {
  reportId: string;
}

export interface SchedulerJobData {
  task: 'tick' | 'daily-maintenance';
}

export interface InboundJobData {
  /** whatsapp_messages.id of the inbound row. */
  messageId: string;
}

export interface OutboundJobData {
  /** whatsapp_messages.id of the outbound row (status QUEUED). */
  messageId: string;
  to: string;
  message: OutboundMessage;
}

/** Dates are serialised as ISO strings by BullMQ. */
export type StatusJobData = Omit<StatusUpdate, 'timestamp'> & { timestamp: string };

/** Transient failures retry with exponential backoff + jitter. */
const RETRYING: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 1000, jitter: 0.5 },
  removeOnComplete: { age: 3600, count: 5000 },
  // Failed jobs are kept for inspection; job data never contains secrets.
  removeOnFail: { age: 7 * 24 * 3600 },
};

export const JOB_OPTIONS = {
  inbound: { ...RETRYING, attempts: 3 },
  outbound: RETRYING,
  status: { ...RETRYING, attempts: 6, backoff: { type: 'exponential', delay: 2000, jitter: 0.5 } },
  reports: { ...RETRYING, attempts: 3, backoff: { type: 'exponential', delay: 5000, jitter: 0.3 } },
  scheduler: { attempts: 1, removeOnComplete: { count: 100 }, removeOnFail: { count: 500 } },
} satisfies Record<keyof typeof QUEUE_NAMES, JobsOptions>;

export interface Queues {
  inbound: Queue<InboundJobData>;
  outbound: Queue<OutboundJobData>;
  status: Queue<StatusJobData>;
  reports: Queue<ReportJobData>;
  scheduler: Queue<SchedulerJobData>;
  close(): Promise<void>;
}

export function createQueues(connection: ConnectionOptions, prefix: string): Queues {
  const inbound = new Queue<InboundJobData>(QUEUE_NAMES.inbound, {
    connection,
    prefix,
    defaultJobOptions: JOB_OPTIONS.inbound,
  });
  const outbound = new Queue<OutboundJobData>(QUEUE_NAMES.outbound, {
    connection,
    prefix,
    defaultJobOptions: JOB_OPTIONS.outbound,
  });
  const status = new Queue<StatusJobData>(QUEUE_NAMES.status, {
    connection,
    prefix,
    defaultJobOptions: JOB_OPTIONS.status,
  });
  const reports = new Queue<ReportJobData>(QUEUE_NAMES.reports, {
    connection,
    prefix,
    defaultJobOptions: JOB_OPTIONS.reports,
  });
  const scheduler = new Queue<SchedulerJobData>(QUEUE_NAMES.scheduler, {
    connection,
    prefix,
    defaultJobOptions: JOB_OPTIONS.scheduler,
  });
  return {
    inbound,
    outbound,
    status,
    reports,
    scheduler,
    close: async () => {
      await Promise.all([
        inbound.close(),
        outbound.close(),
        status.close(),
        reports.close(),
        scheduler.close(),
      ]);
    },
  };
}

/**
 * Deterministic job ids make enqueueing idempotent while a job is pending.
 * (BullMQ custom ids must not contain ':'.)
 */
export const jobIds = {
  inbound: (messageId: string) => `in-${messageId}`,
  outbound: (messageId: string) => `out-${messageId}`,
  report: (reportId: string) => `rep-${reportId}`,
  status: (waMessageId: string, status: string) =>
    `st-${Buffer.from(waMessageId).toString('base64url')}-${status}`,
};
