import { Redis } from 'ioredis';

/**
 * Redis connection factory. BullMQ requires `maxRetriesPerRequest: null` on
 * connections used by workers (blocking commands must not time out).
 */
export function createRedisConnection(url: string, name: string): Redis {
  return new Redis(url, {
    connectionName: `moneymate:${name}`,
    maxRetriesPerRequest: null,
    enableReadyCheck: true,
    lazyConnect: false,
  });
}

export async function pingRedis(redis: Redis): Promise<void> {
  const pong = await redis.ping();
  if (pong !== 'PONG') throw new Error('unexpected ping reply');
}
