import { DelayedError, type Job } from 'bullmq';
import type { ConversationService } from '../../modules/conversation/conversation.service.js';
import * as replies from '../../modules/conversation/replies.js';
import type { UserService } from '../../modules/users/user.service.js';
import type { MessageRepository } from '../../modules/whatsapp/message.repository.js';
import type { MessageSender } from '../../modules/whatsapp/message-sender.js';
import type { WhatsAppProvider } from '../../modules/whatsapp/whatsapp.provider.js';
import type { Logger } from '../../shared/utils/logger.js';
import type { RedisLocks } from '../../shared/utils/redis-lock.js';
import type { UserRateLimiter } from '../../shared/utils/user-rate-limiter.js';
import type { InboundJobData } from '../queues.js';

export interface InboundProcessorDeps {
  messages: MessageRepository;
  users: UserService;
  conversation: ConversationService;
  sender: MessageSender;
  provider: WhatsAppProvider;
  locks: RedisLocks;
  rateLimiter: UserRateLimiter;
  logger: Logger;
}

export type InboundOutcome = 'processed' | 'ignored' | 'duplicate' | 'missing' | 'rate_limited';

const LOCK_TTL_MS = 90_000;
const ORDERING_STALE_MS = 120_000;
const RETRY_DELAY_MS = { locked: 250, ordering: 150 };

/**
 * Processes one inbound WhatsApp message end to end.
 *
 * Guarantees:
 * - At most one message per sender is processed at a time (Redis lock) and in
 *   arrival order (older pending messages are processed first).
 * - Redelivered / re-enqueued messages are no-ops once processed.
 * - Replies are idempotent per (inbound message, position), so a retried job
 *   does not send the same reply twice.
 */
export class InboundProcessor {
  constructor(private readonly deps: InboundProcessorDeps) {}

  async process(job: Job<InboundJobData>, token?: string): Promise<InboundOutcome> {
    const { messages, users, conversation, sender, provider, locks, rateLimiter, logger } = this.deps;
    const row = await messages.findById(job.data.messageId);
    if (!row) return 'missing';
    if (row.status !== 'RECEIVED' && row.status !== 'PROCESSING') return 'duplicate';

    const lock = await locks.acquire(`user:${row.peerWaId}`, LOCK_TTL_MS);
    if (!lock) return this.delay(job, token, RETRY_DELAY_MS.locked);

    try {
      if (await messages.hasEarlierPending(row, ORDERING_STALE_MS)) {
        return await this.delay(job, token, RETRY_DELAY_MS.ordering);
      }
      if (!(await messages.claimInbound(row.id))) return 'duplicate';

      const profileName = readMeta(row.metadata, 'profileName');
      const registration = await users.findOrRegister(row.peerWaId, profileName);
      const created = registration.created;
      let user = registration.user;
      await messages.attachUser(row.id, user.id);

      if (user.status === 'BLOCKED') {
        await messages.finishInbound(row.id, 'IGNORED', { code: 'USER_BLOCKED', message: 'user is blocked' });
        return 'ignored';
      }

      const receivedAt = row.waTimestamp ?? row.createdAt;
      await users.touchLastInbound(user.id, receivedAt);
      if (!user.lastInboundAt || user.lastInboundAt < receivedAt)
        user = { ...user, lastInboundAt: receivedAt };

      if (row.waMessageId) {
        provider.markRead(row.waMessageId).catch((err: unknown) => {
          logger.debug({ err, messageId: row.id }, 'mark-as-read failed (non-fatal)');
        });
      }

      if (row.type === 'REACTION') {
        await messages.finishInbound(row.id, 'IGNORED');
        return 'ignored';
      }

      const decision = await rateLimiter.check(row.peerWaId);
      if (decision !== 'allow') {
        if (decision === 'deny_notify') {
          await sender.send(user, replies.slowDown(), { replyTo: { inboundId: row.id, seq: 0 } });
        }
        await messages.finishInbound(row.id, 'IGNORED', {
          code: 'RATE_LIMITED',
          message: 'per-user rate limit',
        });
        logger.warn({ userId: user.id }, 'inbound message rate limited');
        return 'rate_limited';
      }

      const out = await conversation.handle({ user, message: row, isNewUser: created });
      for (const [seq, reply] of out.replies.entries()) {
        await sender.send(out.user, reply, { replyTo: { inboundId: row.id, seq } });
      }

      await messages.finishInbound(row.id, 'PROCESSED');
      logger.info(
        { messageId: row.id, userId: user.id, type: row.type, replies: out.replies.length, newUser: created },
        'inbound message processed',
      );
      return 'processed';
    } finally {
      await lock.release();
    }
  }

  /**
   * Called when the job has exhausted its attempts: mark the message FAILED
   * and tell the user honestly that it was not processed.
   */
  async onFinalFailure(job: Job<InboundJobData>, err: Error): Promise<void> {
    const { messages, users, sender, logger } = this.deps;
    logger.error({ err, messageId: job.data.messageId }, 'inbound message failed permanently');
    const row = await messages.findById(job.data.messageId);
    if (!row || row.status === 'PROCESSED' || row.status === 'IGNORED') return;
    await messages.finishInbound(row.id, 'FAILED', {
      code: 'PROCESSING_ERROR',
      message: err.message.slice(0, 200),
    });

    const user = await users.findByWaId(row.peerWaId);
    if (user) {
      await sender.send(user, replies.processingError(), { replyTo: { inboundId: row.id, seq: 999 } });
    }
  }

  private async delay(job: Job<InboundJobData>, token: string | undefined, ms: number): Promise<never> {
    await job.moveToDelayed(Date.now() + ms, token);
    throw new DelayedError();
  }
}

function readMeta(meta: unknown, key: string): string | undefined {
  if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
    const v = (meta as Record<string, unknown>)[key];
    return typeof v === 'string' ? v : undefined;
  }
  return undefined;
}
