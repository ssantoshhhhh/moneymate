import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ReportFormat, ReportPayload } from './report-payload.js';

const responseSchema = z.object({
  file_base64: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive(),
  generator_version: z.string(),
  checks: z.array(z.object({ name: z.string(), ok: z.boolean(), detail: z.string().optional() })),
});

export interface RenderedReport {
  data: Buffer;
  sha256: string;
  generatorVersion: string;
  checks: { name: string; ok: boolean; detail?: string | undefined }[];
}

export class ReportRenderError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'ReportRenderError';
  }
}

export const MAX_REPORT_BYTES = 20 * 1024 * 1024;

/** HTTP client for the internal Python reporting service. */
export class ReportingClient {
  constructor(
    private readonly baseUrl: string | undefined,
    private readonly apiKey: string | undefined,
    private readonly timeoutMs = 120_000,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  get configured(): boolean {
    return Boolean(this.baseUrl && this.apiKey);
  }

  async health(): Promise<void> {
    if (!this.baseUrl) throw new Error('reporting service not configured');
    const res = await this.fetchFn(`${this.baseUrl}/health`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) throw new Error(`reporting health ${res.status}`);
  }

  async render(payload: ReportPayload, format: ReportFormat): Promise<RenderedReport> {
    if (!this.baseUrl || !this.apiKey) throw new ReportRenderError('reporting service not configured', false);
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}/render/${format === 'PDF' ? 'pdf' : 'xlsx'}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': this.apiKey },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new ReportRenderError('reporting service unreachable', true);
    }
    if (!res.ok) {
      let detail = '';
      try {
        detail = JSON.stringify(await res.json()).slice(0, 300);
      } catch {
        // ignore
      }
      throw new ReportRenderError(
        `reporting service HTTP ${res.status} ${detail}`,
        res.status >= 500 || res.status === 429,
      );
    }
    const body = responseSchema.parse(await res.json());
    const data = Buffer.from(body.file_base64, 'base64');
    const sha = createHash('sha256').update(data).digest('hex');
    // Verify the file we received is the file the service validated.
    if (sha !== body.sha256 || data.length !== body.size)
      throw new ReportRenderError('report file corrupted in transit', true);
    if (data.length > MAX_REPORT_BYTES) throw new ReportRenderError('report file too large', false);
    const magic = format === 'PDF' ? '%PDF-' : 'PK';
    if (!data.subarray(0, magic.length).equals(Buffer.from(magic)))
      throw new ReportRenderError('unexpected file type', false);
    const failed = body.checks.filter((c) => !c.ok);
    if (failed.length)
      throw new ReportRenderError(
        `workbook validation failed: ${failed.map((c) => c.name).join(', ')}`,
        false,
      );
    return { data, sha256: sha, generatorVersion: body.generator_version, checks: body.checks };
  }
}
