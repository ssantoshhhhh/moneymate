import { createHmac, timingSafeEqual } from 'node:crypto';

const PREFIX = 'sha256=';

/** HMAC-SHA256 of the exact raw request body, as Meta computes it. */
export function computeSignature(rawBody: Buffer, appSecret: string): string {
  return PREFIX + createHmac('sha256', appSecret).update(rawBody).digest('hex');
}

/**
 * Constant-time comparison of the X-Hub-Signature-256 header.
 * Returns false for any malformed header instead of throwing.
 */
export function isValidSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header || !header.startsWith(PREFIX)) return false;
  const provided = header.slice(PREFIX.length);
  if (!/^[0-9a-f]{64}$/i.test(provided)) return false;
  const expected = computeSignature(rawBody, appSecret).slice(PREFIX.length);
  return timingSafeEqual(Buffer.from(provided.toLowerCase(), 'hex'), Buffer.from(expected, 'hex'));
}

/** Constant-time string compare for the webhook verify token. */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
