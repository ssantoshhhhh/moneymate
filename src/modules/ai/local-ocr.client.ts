import { z } from 'zod';

/**
 * HTTP client for the reporting service's local OCR endpoint
 * (POST {REPORTING_SERVICE_URL}/ocr/receipt, raw image bytes + X-API-Key).
 *
 * Privacy: this class never logs. Errors carry status codes and short,
 * content-free messages only - never image bytes, OCR text, merchants or
 * amounts - so callers can log them safely.
 */

const amount = z
  .string()
  .regex(/^\d{1,13}(\.\d{1,4})?$/)
  .nullable();

export const localOcrResponseSchema = z.object({
  detected_kind: z.enum(['upi_screenshot', 'receipt', 'unknown']),
  amount,
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .nullable(),
  type: z.enum(['EXPENSE', 'INCOME']).nullable(),
  merchant: z.string().max(120).nullable(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  date_text: z.string().max(80).nullable(),
  reference: z.string().max(64).nullable(),
  utr: z
    .string()
    .regex(/^\d{12}$/)
    .nullable(),
  tax_amount: amount,
  payment_method: z.enum(['UPI', 'CASH', 'DEBIT_CARD', 'CREDIT_CARD']).nullable(),
  confidence: z.number().min(0).max(1),
  notes: z.array(z.string().max(300)).max(10),
  raw_text: z.string().max(5000),
  line_count: z.number().int().min(0),
});
export type LocalOcrResult = z.infer<typeof localOcrResponseSchema>;

export const OCR_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** Must match MAX_IMAGE_BYTES in reporting-service/app/main.py. */
export const MAX_OCR_IMAGE_BYTES = 16 * 1024 * 1024;

export type LocalOcrErrorCode =
  'NOT_CONFIGURED' | 'BAD_INPUT' | 'TIMEOUT' | 'UNREACHABLE' | 'HTTP' | 'INVALID_RESPONSE';

export class LocalOcrError extends Error {
  constructor(
    message: string,
    public readonly code: LocalOcrErrorCode,
    public readonly retryable: boolean,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'LocalOcrError';
  }
}

export function normaliseImageType(mimeType: string): (typeof OCR_IMAGE_TYPES)[number] | null {
  const t = mimeType.split(';')[0]!.trim().toLowerCase();
  const canonical = t === 'image/jpg' ? 'image/jpeg' : t;
  return (OCR_IMAGE_TYPES as readonly string[]).includes(canonical)
    ? (canonical as (typeof OCR_IMAGE_TYPES)[number])
    : null;
}

export class LocalOcrClient {
  constructor(
    private readonly baseUrl: string | undefined,
    private readonly apiKey: string | undefined,
    private readonly timeoutMs = 60_000,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  get configured(): boolean {
    return Boolean(this.baseUrl && this.apiKey);
  }

  async readReceipt(image: Buffer, mimeType: string, ctx: { today: string }): Promise<LocalOcrResult> {
    if (!this.baseUrl || !this.apiKey)
      throw new LocalOcrError('OCR service not configured', 'NOT_CONFIGURED', false);
    const type = normaliseImageType(mimeType);
    if (!type) throw new LocalOcrError('unsupported image type', 'BAD_INPUT', false);
    if (image.length === 0 || image.length > MAX_OCR_IMAGE_BYTES)
      throw new LocalOcrError('image empty or too large', 'BAD_INPUT', false);

    const url = new URL(`${this.baseUrl.replace(/\/+$/, '')}/ocr/receipt`);
    if (/^\d{4}-\d{2}-\d{2}$/.test(ctx.today)) url.searchParams.set('today', ctx.today);

    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: 'POST',
        headers: { 'content-type': type, 'x-api-key': this.apiKey },
        body: Uint8Array.from(image),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'))
        throw new LocalOcrError('OCR service timed out', 'TIMEOUT', true);
      throw new LocalOcrError('OCR service unreachable', 'UNREACHABLE', true);
    }
    if (!res.ok) {
      // The body is not read: error details are not needed and stay out of logs.
      throw new LocalOcrError(
        `OCR service HTTP ${res.status}`,
        'HTTP',
        res.status >= 500 || res.status === 429,
        res.status,
      );
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new LocalOcrError('OCR service returned invalid JSON', 'INVALID_RESPONSE', false);
    }
    const parsed = localOcrResponseSchema.safeParse(json);
    if (!parsed.success) {
      // Field paths only - never the values.
      const fields = parsed.error.issues.map((i) => i.path.join('.')).slice(0, 5);
      throw new LocalOcrError(
        `OCR response failed validation (${fields.join(', ')})`,
        'INVALID_RESPONSE',
        false,
      );
    }
    return parsed.data;
  }
}
