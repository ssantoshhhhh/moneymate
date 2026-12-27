import { randomBytes } from 'node:crypto';
import { parseEnvironment, type Environment } from '../../src/config/environment.js';
import { TEST_APP_SECRET, TEST_PHONE_NUMBER_ID } from './webhook-fixtures.js';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
export const hasDb = Boolean(TEST_DATABASE_URL);
export const hasDbAndRedis = Boolean(TEST_DATABASE_URL && TEST_REDIS_URL);

/** Environment for integration/E2E tests: isolated queue prefix per run. */
export function integrationEnv(overrides: Record<string, string> = {}): Environment {
  return parseEnvironment({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: TEST_DATABASE_URL ?? '',
    REDIS_URL: TEST_REDIS_URL ?? 'redis://localhost:47104',
    QUEUE_PREFIX: `mmtest-${randomBytes(4).toString('hex')}`,
    WHATSAPP_PROVIDER: 'mock',
    WHATSAPP_APP_SECRET: TEST_APP_SECRET,
    WHATSAPP_VERIFY_TOKEN: 'verify-me',
    WHATSAPP_PHONE_NUMBER_ID: TEST_PHONE_NUMBER_ID,
    ...overrides,
  });
}

/** Polls until `fn` returns a truthy value or the timeout elapses. */
export async function waitFor<T>(
  fn: () => Promise<T> | T,
  timeoutMs = 8000,
  intervalMs = 50,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v as NonNullable<T>;
    } catch (err) {
      last = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timed out${last instanceof Error ? `: ${last.message}` : ''}`);
}
