import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

const RELEASE_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end`;

export interface Lock {
  release(): Promise<void>;
}

/**
 * Minimal single-instance Redis mutex (SET NX PX + compare-and-delete).
 * Used to serialise processing per WhatsApp user. The TTL bounds how long a
 * crashed worker can block that user.
 */
export class RedisLocks {
  constructor(
    private readonly redis: Redis,
    private readonly prefix: string,
  ) {}

  async acquire(key: string, ttlMs: number): Promise<Lock | null> {
    const fullKey = `${this.prefix}:lock:${key}`;
    const token = randomUUID();
    const ok = await this.redis.set(fullKey, token, 'PX', ttlMs, 'NX');
    if (ok !== 'OK') return null;
    return {
      release: async () => {
        await this.redis.eval(RELEASE_SCRIPT, 1, fullKey, token);
      },
    };
  }
}
