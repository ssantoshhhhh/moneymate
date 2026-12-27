import { Worker, type Job } from 'bullmq';
import type { Container } from '../container.js';
import {
  QUEUE_NAMES,
  type InboundJobData,
  type OutboundJobData,
  type ReportJobData,
  type SchedulerJobData,
  type StatusJobData,
} from './queues.js';

export interface RunningWorkers {
  workers: Worker[];
  close(): Promise<void>;
}

function isFinalFailure(job: Job | undefined, err: Error): boolean {
  if (!job) return false;
  return err.name === 'UnrecoverableError' || job.attemptsMade >= (job.opts.attempts ?? 1);
}

/** Starts the BullMQ workers for all WhatsApp queues. */
export function startWorkers(
  c: Container,
  options: { concurrency: number; recoveryIntervalMs?: number; scheduler?: boolean },
): RunningWorkers {
  const connection = c.redis;
  const prefix = c.env.QUEUE_PREFIX;

  const inbound = new Worker<InboundJobData>(
    QUEUE_NAMES.inbound,
    (job, token) => c.inboundProcessor.process(job, token),
    { connection, prefix, concurrency: options.concurrency },
  );
  inbound.on('failed', (job, err) => {
    if (job && isFinalFailure(job, err)) {
      c.inboundProcessor.onFinalFailure(job, err).catch((e: unknown) => {
        c.logger.error({ err: e }, 'inbound final-failure handler failed');
      });
    }
  });

  const outbound = new Worker<OutboundJobData>(
    QUEUE_NAMES.outbound,
    (job) => c.outboundProcessor.process(job),
    {
      connection,
      prefix,
      concurrency: options.concurrency,
      // Global send-rate cap across all worker replicas (shared Redis limiter).
      limiter: { max: c.whatsappConfig.maxSendsPerSecond, duration: 1000 },
    },
  );

  const status = new Worker<StatusJobData>(QUEUE_NAMES.status, (job) => c.statusProcessor.process(job), {
    connection,
    prefix,
    concurrency: options.concurrency,
  });

  const reports = new Worker<ReportJobData>(
    QUEUE_NAMES.reports,
    (job) => c.reports.generateAndDeliver(job.data.reportId),
    {
      connection,
      prefix,
      concurrency: 2,
      lockDuration: 180_000,
    },
  );
  reports.on('failed', (job, err) => {
    if (job && isFinalFailure(job, err)) {
      c.reports
        .onFinalFailure(job.data.reportId, err)
        .catch((e: unknown) => c.logger.error({ err: e }, 'report failure handler failed'));
    }
  });

  const workers: Worker[] = [inbound, outbound, status, reports];

  if (options.scheduler) {
    const scheduler = new Worker<SchedulerJobData>(
      QUEUE_NAMES.scheduler,
      async (job) => (job.data.task === 'tick' ? c.scheduler.tick() : c.scheduler.maintenance()),
      { connection, prefix, concurrency: 1, lockDuration: 300_000 },
    );
    workers.push(scheduler);
    // Job schedulers are upserted idempotently: N worker replicas still produce one job per tick.
    void c.queues.scheduler
      .upsertJobScheduler('tick', { every: 60_000 }, { name: 'tick', data: { task: 'tick' } })
      .then(() =>
        c.queues.scheduler.upsertJobScheduler(
          'maintenance',
          { pattern: '15 * * * *' },
          { name: 'maintenance', data: { task: 'daily-maintenance' } },
        ),
      )
      .catch((err: unknown) => c.logger.error({ err }, 'failed to register job schedulers'));
  }

  for (const w of workers) {
    w.on('error', (err) => c.logger.error({ err, queue: w.name }, 'worker error'));
  }

  const interval = options.recoveryIntervalMs ?? 60_000;
  const timer = setInterval(() => {
    c.recovery.run().catch((err: unknown) => c.logger.error({ err }, 'inbound recovery failed'));
  }, interval);
  timer.unref();

  return {
    workers,
    close: async () => {
      clearInterval(timer);
      // close() waits for active jobs to finish.
      await Promise.all(workers.map((w) => w.close()));
    },
  };
}
