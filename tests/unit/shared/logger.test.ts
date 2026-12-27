import { Writable } from 'node:stream';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { REDACTED_PATHS, serializeError } from '../../../src/shared/utils/logger.js';

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(String(chunk));
      cb();
    },
  });
  const logger = pino({ redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' } }, stream);
  return { logger, lines };
}

describe('logger redaction', () => {
  it('redacts financial and personal fields', () => {
    const { logger, lines } = capture();
    logger.info({
      tx: { amount: '200.00', description: 'Lunch', merchant: 'Cafe' },
      user: { phoneNumber: '+9198' },
    });
    const out = lines.join('');
    expect(out).not.toContain('200.00');
    expect(out).not.toContain('Lunch');
    expect(out).not.toContain('Cafe');
    expect(out).not.toContain('+9198');
    expect(out).toContain('[REDACTED]');
  });

  it('redacts credentials', () => {
    const { logger, lines } = capture();
    logger.info({ cfg: { accessToken: 'EAAG-secret', apiKey: 'sk-secret' } });
    const out = lines.join('');
    expect(out).not.toContain('EAAG-secret');
    expect(out).not.toContain('sk-secret');
  });

  it('redacts sensitive request headers and body', () => {
    const { logger, lines } = capture();
    logger.info({
      req: {
        headers: { authorization: 'Bearer abc', 'x-hub-signature-256': 'sha256=xyz' },
        body: { text: 'hi' },
      },
    });
    const out = lines.join('');
    expect(out).not.toContain('Bearer abc');
    expect(out).not.toContain('sha256=xyz');
    expect(out).not.toContain('"hi"');
  });
});

describe('error serializer', () => {
  it('withholds database error messages that may contain query values', () => {
    const e = Object.assign(new Error('Invalid value: amount "999.00" description "Lunch at Taj"'), {
      name: 'PrismaClientValidationError',
    });
    const out = JSON.stringify(serializeError(e));
    expect(out).not.toContain('999.00');
    expect(out).not.toContain('Taj');
    expect(out).toContain('PrismaClientValidationError');
  });

  it('keeps ordinary error messages and codes', () => {
    expect(serializeError(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))).toMatchObject({
      message: 'timeout',
      code: 'ETIMEDOUT',
    });
  });
});
