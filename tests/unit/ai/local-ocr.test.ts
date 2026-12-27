import { describe, expect, it } from 'vitest';
import { receiptSchema } from '../../../src/modules/ai/ai.contract.js';
import { AiError, type InterpretInput } from '../../../src/modules/ai/ai.provider.js';
import {
  HybridRulesOcrProvider,
  MIN_OCR_CONFIDENCE,
  toReceiptExtraction,
} from '../../../src/modules/ai/hybrid-rules-ocr.provider.js';
import {
  LocalOcrClient,
  LocalOcrError,
  MAX_OCR_IMAGE_BYTES,
  normaliseImageType,
  type LocalOcrResult,
} from '../../../src/modules/ai/local-ocr.client.js';
import { RulesAiProvider } from '../../../src/modules/ai/rules.provider.js';
import type { Logger } from '../../../src/shared/utils/logger.js';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const ctx = { today: '2026-12-27', currency: 'INR' };

const phonepe: LocalOcrResult = {
  detected_kind: 'upi_screenshot',
  amount: '1250.00',
  currency: 'INR',
  type: 'EXPENSE',
  merchant: 'RAMESH KIRANA STORE',
  date: '2026-12-26',
  date_text: '26 Dec 2026',
  reference: '412345678901',
  utr: '412345678901',
  tax_amount: null,
  payment_method: 'UPI',
  confidence: 0.93,
  notes: [],
  raw_text: 'Paid to\nRAMESH KIRANA STORE\n₹1,250',
  line_count: 14,
};
const receipt: LocalOcrResult = {
  ...phonepe,
  detected_kind: 'receipt',
  amount: '112.36',
  type: 'EXPENSE',
  merchant: 'DMART',
  reference: null,
  utr: null,
  tax_amount: '5.36',
  payment_method: 'CASH',
  confidence: 0.88,
};

interface Call {
  url: string;
  method: string | undefined;
  headers: Record<string, string>;
  body: Uint8Array;
}

function fakeFetch(responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn = (async (url: URL | string, init: RequestInit) => {
    calls.push({
      url: String(url),
      method: init.method,
      headers: init.headers as Record<string, string>,
      body: init.body as Uint8Array,
    });
    const r = responses.shift()!;
    if (r instanceof Error) throw r;
    return r;
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const client = (fn: typeof fetch) => new LocalOcrClient('http://reporting:8000/', 'k'.repeat(32), 1000, fn);

/** Captures everything logged so tests can assert no content leaks. */
function recordingLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const rec = (...args: unknown[]) => void lines.push(JSON.stringify(args));
  const logger = {
    info: rec,
    warn: rec,
    error: rec,
    debug: rec,
    trace: rec,
    fatal: rec,
  } as unknown as Logger;
  return { logger, lines };
}

// --------------------------------------------------------------------------- client

describe('LocalOcrClient', () => {
  it('posts the raw image with the API key, content type and the user date', async () => {
    const { fn, calls } = fakeFetch([json(phonepe)]);
    const r = await client(fn).readReceipt(JPEG, 'image/jpeg', { today: '2026-12-27' });
    expect(r.amount).toBe('1250.00');
    const call = calls[0]!;
    expect(call.url).toBe('http://reporting:8000/ocr/receipt?today=2026-12-27');
    expect(call.method).toBe('POST');
    expect(call.headers).toMatchObject({ 'content-type': 'image/jpeg', 'x-api-key': 'k'.repeat(32) });
    expect(Buffer.from(call.body).equals(JPEG)).toBe(true);
  });

  it('normalises image types and refuses others before any network call', async () => {
    expect(normaliseImageType('image/JPG; charset=binary')).toBe('image/jpeg');
    expect(normaliseImageType('image/webp')).toBe('image/webp');
    expect(normaliseImageType('application/pdf')).toBeNull();
    const { fn, calls } = fakeFetch([]);
    await expect(client(fn).readReceipt(JPEG, 'application/pdf', ctx)).rejects.toMatchObject({
      code: 'BAD_INPUT',
    });
    await expect(client(fn).readReceipt(Buffer.alloc(0), 'image/png', ctx)).rejects.toMatchObject({
      code: 'BAD_INPUT',
    });
    await expect(
      client(fn).readReceipt(Buffer.alloc(MAX_OCR_IMAGE_BYTES + 1), 'image/png', ctx),
    ).rejects.toMatchObject({ code: 'BAD_INPUT' });
    expect(calls).toHaveLength(0);
  });

  it('is unusable when not configured', async () => {
    const c = new LocalOcrClient(undefined, undefined);
    expect(c.configured).toBe(false);
    await expect(c.readReceipt(JPEG, 'image/jpeg', ctx)).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
  });

  it('classifies transport failures as retryable', async () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    const { fn } = fakeFetch([timeout, new TypeError('fetch failed')]);
    await expect(client(fn).readReceipt(JPEG, 'image/jpeg', ctx)).rejects.toMatchObject({
      code: 'TIMEOUT',
      retryable: true,
    });
    await expect(client(fn).readReceipt(JPEG, 'image/jpeg', ctx)).rejects.toMatchObject({
      code: 'UNREACHABLE',
      retryable: true,
    });
  });

  it('maps HTTP errors without reading or exposing the body', async () => {
    const { fn } = fakeFetch([json({ detail: 'secret RAMESH 1250' }, 422), json({}, 503), json({}, 401)]);
    const e1 = await client(fn)
      .readReceipt(JPEG, 'image/jpeg', ctx)
      .catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(LocalOcrError);
    expect(e1).toMatchObject({ code: 'HTTP', status: 422, retryable: false });
    expect((e1 as Error).message).not.toContain('RAMESH');
    await expect(client(fn).readReceipt(JPEG, 'image/jpeg', ctx)).rejects.toMatchObject({
      status: 503,
      retryable: true,
    });
    await expect(client(fn).readReceipt(JPEG, 'image/jpeg', ctx)).rejects.toMatchObject({
      status: 401,
      retryable: false,
    });
  });

  it('rejects malformed responses, naming fields but not values', async () => {
    const { fn } = fakeFetch([
      json({ ...phonepe, amount: '₹1,250 RAMESH' }),
      new Response('not json', { status: 200 }),
    ]);
    const e = await client(fn)
      .readReceipt(JPEG, 'image/jpeg', ctx)
      .catch((x: unknown) => x);
    expect(e).toMatchObject({ code: 'INVALID_RESPONSE' });
    expect((e as Error).message).toContain('amount');
    expect((e as Error).message).not.toContain('RAMESH');
    await expect(client(fn).readReceipt(JPEG, 'image/jpeg', ctx)).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });
});

// --------------------------------------------------------------------------- provider

const ocrReturning = (r: LocalOcrResult | Error) => ({
  calls: 0,
  async readReceipt() {
    this.calls++;
    if (r instanceof Error) throw r;
    return r;
  },
});

describe('HybridRulesOcrProvider', () => {
  it('reads receipts locally but no voice, and keeps the rules engine for text', async () => {
    const p = new HybridRulesOcrProvider(ocrReturning(phonepe));
    expect(p.supportsReceipts).toBe(true);
    expect(p.supportsVoice).toBe(false);
    const input: InterpretInput = {
      text: 'paid 200 to groceries',
      source: 'TEXT',
      today: '2026-12-27',
      localTime: '21:00',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      categories: { expense: ['Groceries'], income: ['Salary'] },
      accounts: [],
      pending: null,
      recent: [],
    };
    expect(await p.interpret(input)).toEqual(await new RulesAiProvider().interpret(input));
    await expect(p.transcribe(Buffer.from('x'), 'audio/ogg')).rejects.toMatchObject({
      code: 'NOT_SUPPORTED',
    });
  });

  it('maps a PhonePe screenshot onto the receipt contract', async () => {
    const r = await new HybridRulesOcrProvider(ocrReturning(phonepe)).extractReceipt(JPEG, 'image/jpeg', ctx);
    expect(receiptSchema.parse(r)).toEqual(r);
    expect(r).toMatchObject({
      is_receipt: true,
      kind: 'upi_screenshot',
      type: 'EXPENSE',
      merchant: 'RAMESH KIRANA STORE',
      total_amount: '1250.00',
      currency: 'INR',
      date: '2026-12-26',
      payment_method: 'UPI',
      reference: '412345678901',
      category: null,
      items: [],
    });
  });

  it('keeps money received as income', async () => {
    const income = { ...phonepe, type: 'INCOME' as const, merchant: 'PRIYA SHARMA' };
    const r = await new HybridRulesOcrProvider(ocrReturning(income)).extractReceipt(JPEG, 'image/png', ctx);
    expect(r.type).toBe('INCOME');
  });

  it('maps a paper receipt including tax', async () => {
    const r = await new HybridRulesOcrProvider(ocrReturning(receipt)).extractReceipt(JPEG, 'image/jpeg', ctx);
    expect(r).toMatchObject({
      kind: 'receipt',
      total_amount: '112.36',
      tax_amount: '5.36',
      payment_method: 'CASH',
    });
  });

  it('reports an unrecognised image as not a receipt (no amount carried over)', () => {
    const r = toReceiptExtraction({ ...receipt, detected_kind: 'unknown', amount: '99.00' });
    expect(r).toMatchObject({ is_receipt: false, total_amount: null, kind: null });
  });

  it('passes a recognised receipt without a total through, so the user is asked to type it', () => {
    const r = toReceiptExtraction({ ...receipt, amount: null, confidence: 0 });
    expect(r).toMatchObject({ is_receipt: true, total_amount: null });
  });

  it('fails with AiError when no text was found or confidence is too low', async () => {
    const empty = {
      ...phonepe,
      detected_kind: 'unknown' as const,
      amount: null,
      line_count: 0,
      confidence: 0,
    };
    await expect(
      new HybridRulesOcrProvider(ocrReturning(empty)).extractReceipt(JPEG, 'image/jpeg', ctx),
    ).rejects.toMatchObject({ name: 'AiError', code: 'INVALID_OUTPUT' });
    const blurry = { ...phonepe, confidence: MIN_OCR_CONFIDENCE - 0.01 };
    await expect(
      new HybridRulesOcrProvider(ocrReturning(blurry)).extractReceipt(JPEG, 'image/jpeg', ctx),
    ).rejects.toBeInstanceOf(AiError);
  });

  it.each([
    [new LocalOcrError('OCR service unreachable', 'UNREACHABLE', true), 'UPSTREAM', true],
    [new LocalOcrError('OCR service timed out', 'TIMEOUT', true), 'TIMEOUT', true],
    [new LocalOcrError('OCR service HTTP 503', 'HTTP', true, 503), 'UPSTREAM', true],
    [new LocalOcrError('OCR service HTTP 429', 'HTTP', true, 429), 'RATE_LIMITED', true],
    [new LocalOcrError('OCR service HTTP 422', 'HTTP', false, 422), 'REFUSED', false],
    [new LocalOcrError('unsupported image type', 'BAD_INPUT', false), 'NOT_SUPPORTED', false],
    [new LocalOcrError('bad', 'INVALID_RESPONSE', false), 'INVALID_OUTPUT', false],
    [new Error('boom'), 'UPSTREAM', true],
  ] as const)('turns service errors into AiError (%s)', async (err, code, retryable) => {
    const p = new HybridRulesOcrProvider(ocrReturning(err));
    await expect(p.extractReceipt(JPEG, 'image/jpeg', ctx)).rejects.toMatchObject({
      name: 'AiError',
      code,
      retryable,
    });
  });

  it('rejects OCR output that breaks the receipt contract', () => {
    expect(() => toReceiptExtraction({ ...phonepe, merchant: 'x'.repeat(600) })).toThrow(AiError);
  });

  it('logs only the shape of the result, never its content', async () => {
    const { logger, lines } = recordingLogger();
    await new HybridRulesOcrProvider(ocrReturning(phonepe), logger).extractReceipt(JPEG, 'image/jpeg', ctx);
    const logged = lines.join('\n');
    expect(logged).toContain('upi_screenshot');
    for (const secret of ['RAMESH', '1250', '412345678901', 'Paid to']) expect(logged).not.toContain(secret);
  });
});
