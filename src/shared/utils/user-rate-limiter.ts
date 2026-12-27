import type { Redis } from 'ioredis';

export type RateDecision = 'allow' | 'deny_notify' | 'deny_silent';

/**
 * Fixed-window per-user message limiter backed by Redis.
 * The first rejected message in a window gets a "slow down" reply; further
 * ones are dropped silently so a flood cannot make us flood back.
 */
export class UserRateLimiter {
  constructor(
    private readonly redis: Redis,
    private readonly prefix: string,
    private readonly limitPerMinute: number,
    private readonly now: () => number = Date.now,
  ) {}

  async check(subject: string): Promise<RateDecision> {
    const window = Math.floor(this.now() / 60_000);
    const key = `${this.prefix}:rl:user:${subject}:${window}`;
    const [[, count]] = (await this.redis.multi().incr(key).expire(key, 120).exec()) as [[unknown, number]];
    if (count <= this.limitPerMinute) return 'allow';
    return count === this.limitPerMinute + 1 ? 'deny_notify' : 'deny_silent';
  }
}
