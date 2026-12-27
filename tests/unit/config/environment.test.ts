import { describe, expect, it } from 'vitest';
import { EnvironmentValidationError, parseEnvironment } from '../../../src/config/environment.js';

const base = { DATABASE_URL: 'postgresql://u:p@localhost:5432/db' };

describe('parseEnvironment', () => {
  it('applies documented defaults', () => {
    const env = parseEnvironment({ ...base });
    expect(env.PORT).toBe(47100);
    expect(env.NODE_ENV).toBe('development');
    expect(env.APP_TIMEZONE).toBe('Asia/Kolkata');
    expect(env.DEFAULT_CURRENCY).toBe('INR');
    expect(env.WHATSAPP_PROVIDER).toBe('mock');
    expect(env.AI_PROVIDER).toBe('rules');
    expect(env.ENABLE_SCHEDULER).toBe(false);
    expect(env.REDIS_URL).toBe('redis://localhost:47104');
    expect(env.QUEUE_PREFIX).toBe('moneymate');
  });

  it('rejects a non-redis REDIS_URL and a malformed queue prefix', () => {
    expect(() => parseEnvironment({ ...base, REDIS_URL: 'http://x' })).toThrow(/REDIS_URL/);
    expect(() => parseEnvironment({ ...base, QUEUE_PREFIX: 'Bad:Prefix' })).toThrow(/QUEUE_PREFIX/);
  });

  it('treats empty strings as unset (matches a blank .env.example)', () => {
    const env = parseEnvironment({ ...base, OPENAI_API_KEY: '', REPORTING_SERVICE_URL: '  ' });
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.REPORTING_SERVICE_URL).toBeUndefined();
  });

  it('rejects a missing or non-postgres DATABASE_URL', () => {
    expect(() => parseEnvironment({})).toThrow(EnvironmentValidationError);
    expect(() => parseEnvironment({ DATABASE_URL: 'mysql://x' })).toThrow(/DATABASE_URL/);
  });

  it('rejects invalid timezone and currency', () => {
    expect(() => parseEnvironment({ ...base, APP_TIMEZONE: 'Mars/Olympus' })).toThrow(/APP_TIMEZONE/);
    expect(() => parseEnvironment({ ...base, DEFAULT_CURRENCY: 'rupees' })).toThrow(/DEFAULT_CURRENCY/);
  });

  it('coerces numeric and boolean values', () => {
    const env = parseEnvironment({ ...base, PORT: '8080', ENABLE_SCHEDULER: 'true' });
    expect(env.PORT).toBe(8080);
    expect(env.ENABLE_SCHEDULER).toBe(true);
  });

  it('forbids mock providers in production but allows the rules engine', () => {
    expect(() => parseEnvironment({ ...base, NODE_ENV: 'production' })).toThrow(
      /WHATSAPP_PROVIDER=mock is not allowed/,
    );
    expect(() => parseEnvironment({ ...base, NODE_ENV: 'production', AI_PROVIDER: 'mock' })).toThrow(
      /AI_PROVIDER=mock is for tests/,
    );
    const env = parseEnvironment({
      ...base,
      NODE_ENV: 'production',
      WHATSAPP_PROVIDER: 'meta',
      WHATSAPP_ACCESS_TOKEN: 't',
      WHATSAPP_PHONE_NUMBER_ID: '1',
      WHATSAPP_VERIFY_TOKEN: 'v',
      WHATSAPP_APP_SECRET: '0123456789abcdef0123',
      REPORTING_SERVICE_URL: 'http://reporting-service:8000',
      REPORTING_SERVICE_API_KEY: 'a-long-random-reporting-key-123456',
    });
    expect(env.AI_PROVIDER).toBe('rules');
  });

  it('requires real credentials in production', () => {
    const err = captureError(() =>
      parseEnvironment({ ...base, NODE_ENV: 'production', WHATSAPP_PROVIDER: 'meta', AI_PROVIDER: 'openai' }),
    );
    const all = err.issues.join('\n');
    expect(all).toMatch(/WHATSAPP_ACCESS_TOKEN/);
    expect(all).toMatch(/WHATSAPP_APP_SECRET/);
    expect(all).toMatch(/OPENAI_API_KEY/);
  });

  it('accepts a complete production configuration', () => {
    const env = parseEnvironment({
      ...base,
      NODE_ENV: 'production',
      WHATSAPP_PROVIDER: 'meta',
      WHATSAPP_ACCESS_TOKEN: 't',
      WHATSAPP_PHONE_NUMBER_ID: '123',
      WHATSAPP_VERIFY_TOKEN: 'v',
      WHATSAPP_APP_SECRET: '0123456789abcdef0123',
      AI_PROVIDER: 'openai',
      OPENAI_API_KEY: 'k',
      OPENAI_MODEL: 'some-model',
      REPORTING_SERVICE_URL: 'http://reporting-service:8000',
      REPORTING_SERVICE_API_KEY: 'a-long-random-reporting-key-123456',
    });
    expect(env.NODE_ENV).toBe('production');
  });

  it('rejects an implausibly short app secret in production', () => {
    expect(() =>
      parseEnvironment({
        ...base,
        NODE_ENV: 'production',
        WHATSAPP_PROVIDER: 'meta',
        WHATSAPP_ACCESS_TOKEN: 't',
        WHATSAPP_PHONE_NUMBER_ID: '1',
        WHATSAPP_VERIFY_TOKEN: 'v',
        WHATSAPP_APP_SECRET: 'short',
        AI_PROVIDER: 'openai',
        OPENAI_API_KEY: 'k',
        OPENAI_MODEL: 'm',
      }),
    ).toThrow(/WHATSAPP_APP_SECRET looks too short/);
  });

  it('rejects the .env.example development secrets in production', () => {
    expect(() =>
      parseEnvironment({
        ...base,
        NODE_ENV: 'production',
        WHATSAPP_PROVIDER: 'meta',
        WHATSAPP_ACCESS_TOKEN: 't',
        WHATSAPP_PHONE_NUMBER_ID: '1',
        WHATSAPP_VERIFY_TOKEN: 'dev-only-verify-token',
        WHATSAPP_APP_SECRET: 'dev-only-app-secret-change-me',
        AI_PROVIDER: 'openai',
        OPENAI_API_KEY: 'k',
        OPENAI_MODEL: 'm',
      }),
    ).toThrow(/WHATSAPP_APP_SECRET still has the \.env\.example development value/);
  });

  it('never echoes secret values in error messages', () => {
    const secret = 'super-secret-value-123';
    const err = captureError(() => parseEnvironment({ DATABASE_URL: secret }));
    expect(err.message).not.toContain(secret);
  });
});

function captureError(fn: () => unknown): EnvironmentValidationError {
  try {
    fn();
  } catch (e) {
    if (e instanceof EnvironmentValidationError) return e;
    throw e;
  }
  throw new Error('expected EnvironmentValidationError');
}
