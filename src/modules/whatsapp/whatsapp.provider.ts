import type { DownloadedMedia, OutboundMessage, SendResult } from './whatsapp.types.js';

/**
 * Port for any WhatsApp transport (Meta Cloud API today; a BSP tomorrow).
 * Implementations must throw WhatsAppApiError for API failures so callers can
 * decide whether to retry.
 */
export interface WhatsAppProvider {
  readonly name: string;
  send(to: string, message: OutboundMessage): Promise<SendResult>;
  markRead(waMessageId: string): Promise<void>;
  uploadMedia(data: Buffer, mimeType: string, filename: string): Promise<{ mediaId: string }>;
  downloadMedia(mediaId: string, maxBytes: number): Promise<DownloadedMedia>;
}

export class WhatsAppApiError extends Error {
  constructor(
    message: string,
    public readonly httpStatus: number | undefined,
    public readonly code: string | undefined,
    /** true => transient (rate limit, 5xx, network); safe to retry later. */
    public readonly retryable: boolean,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'WhatsAppApiError';
  }
}

/**
 * Meta error codes that indicate a transient condition.
 * https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes
 */
export const RETRYABLE_META_CODES = new Set([
  '1', // API unknown
  '2', // API service temporarily unavailable
  '4', // application request limit reached
  '80007', // WABA rate limit
  '130429', // throughput rate limit
  '131000', // generic "something went wrong"
  '131016', // service unavailable
  '131056', // pair rate limit (same recipient too fast)
  '133004', // server temporarily unavailable
]);

/** Re-engagement required: user's 24h window is closed; only templates are allowed. */
export const OUTSIDE_WINDOW_CODE = '131047';
