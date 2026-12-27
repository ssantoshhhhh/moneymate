import { describe, expect, it } from 'vitest';
import { computeSignature, isValidSignature, safeEqual } from '../../../src/modules/whatsapp/signature.js';

const secret = 'app-secret-value';
const body = Buffer.from('{"object":"whatsapp_business_account"}');

describe('webhook signature', () => {
  it('accepts the signature Meta would compute', () => {
    expect(isValidSignature(body, computeSignature(body, secret), secret)).toBe(true);
  });

  it('accepts upper-case hex', () => {
    const sig = computeSignature(body, secret);
    expect(isValidSignature(body, `sha256=${sig.slice(7).toUpperCase()}`, secret)).toBe(true);
  });

  it('rejects a signature made with another secret', () => {
    expect(isValidSignature(body, computeSignature(body, 'other'), secret)).toBe(false);
  });

  it('rejects when the body was modified by a single byte', () => {
    const sig = computeSignature(body, secret);
    expect(isValidSignature(Buffer.from(body.toString().replace('w', 'W')), sig, secret)).toBe(false);
  });

  it.each([
    undefined,
    '',
    'sha1=abc',
    'sha256=',
    'sha256=zz',
    `sha256=${'a'.repeat(63)}`,
    `sha256=${'a'.repeat(65)}`,
  ])('rejects malformed header %s without throwing', (header) => {
    expect(isValidSignature(body, header, secret)).toBe(false);
  });

  it('safeEqual compares tokens exactly', () => {
    expect(safeEqual('token', 'token')).toBe(true);
    expect(safeEqual('token', 'token2')).toBe(false);
    expect(safeEqual('token', 'tokeN')).toBe(false);
  });
});
