import { randomUUID } from 'node:crypto';
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Logger } from '../../shared/utils/logger.js';
import { toMetaPayload } from './meta-cloud.provider.js';
import { WhatsAppApiError, type WhatsAppProvider } from './whatsapp.provider.js';
import type { DownloadedMedia, OutboundMessage, SendResult } from './whatsapp.types.js';

export interface SentRecord {
  to: string;
  message: OutboundMessage;
  waMessageId: string;
  at: Date;
}

/**
 * Development / test provider. Performs no network calls.
 *
 * - Runs the same payload validation as the Meta provider (so tests catch
 *   e.g. a 21-character button title).
 * - Keeps an in-memory outbox for assertions.
 * - Optionally appends to a JSONL file so a developer can watch replies
 *   (`tail -f`) while simulating inbound webhooks.
 * - `failNext()` lets tests inject API failures.
 *
 * It never pretends to be the real integration: ids are prefixed `wamid.mock-`.
 */
export class MockWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'mock';
  readonly sent: SentRecord[] = [];
  readonly read: string[] = [];
  readonly uploads: { mediaId: string; filename: string; mimeType: string; size: number; data: Buffer }[] =
    [];
  private readonly failures: WhatsAppApiError[] = [];
  private readonly media = new Map<string, DownloadedMedia>();

  constructor(
    private readonly logger: Logger,
    private readonly outboxFile?: string,
  ) {}

  /** Queue an error to be thrown by the next send/upload call. */
  failNext(error: WhatsAppApiError): void {
    this.failures.push(error);
  }

  /** Register media that downloadMedia() should return (tests). */
  putMedia(media: DownloadedMedia): void {
    this.media.set(media.id, media);
  }

  reset(): void {
    this.sent.length = 0;
    this.read.length = 0;
    this.uploads.length = 0;
    this.failures.length = 0;
  }

  async send(to: string, message: OutboundMessage): Promise<SendResult> {
    const failure = this.failures.shift();
    if (failure) throw failure;
    toMetaPayload(message); // validate exactly like the real provider
    const waMessageId = `wamid.mock-${randomUUID()}`;
    const record = { to, message, waMessageId, at: new Date() };
    this.sent.push(record);
    this.logger.info({ kind: message.kind, waMessageId }, 'mock whatsapp: message sent');
    if (this.outboxFile) {
      await mkdir(dirname(this.outboxFile), { recursive: true });
      await appendFile(this.outboxFile, `${JSON.stringify(record)}\n`, { mode: 0o600 });
    }
    return { waMessageId };
  }

  async markRead(waMessageId: string): Promise<void> {
    this.read.push(waMessageId);
  }

  async uploadMedia(data: Buffer, mimeType: string, filename: string): Promise<{ mediaId: string }> {
    const failure = this.failures.shift();
    if (failure) throw failure;
    const mediaId = `mock-media-${randomUUID()}`;
    this.uploads.push({ mediaId, filename, mimeType, size: data.length, data });
    return { mediaId };
  }

  async downloadMedia(mediaId: string, maxBytes: number): Promise<DownloadedMedia> {
    const media = this.media.get(mediaId);
    if (!media) throw new WhatsAppApiError('unknown media id', 404, '100', false);
    if (media.data.length > maxBytes) {
      throw new WhatsAppApiError(`media exceeds ${maxBytes} bytes`, 200, 'MEDIA_TOO_LARGE', false);
    }
    return media;
  }

  /** Test helper: texts of all sent messages in order. */
  sentBodies(): string[] {
    return this.sent.map(({ message }) =>
      message.kind === 'text' || message.kind === 'buttons' || message.kind === 'list'
        ? message.body
        : `[${message.kind}]`,
    );
  }
}
