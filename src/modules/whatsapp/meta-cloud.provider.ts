import type { WhatsAppConfig } from '../../config/whatsapp.js';
import type { Logger } from '../../shared/utils/logger.js';
import { RETRYABLE_META_CODES, WhatsAppApiError, type WhatsAppProvider } from './whatsapp.provider.js';
import type { DownloadedMedia, OutboundMessage, SendResult } from './whatsapp.types.js';

/** WhatsApp Cloud API limits we validate locally to fail fast with a clear error. */
export const LIMITS = {
  textBody: 4096,
  interactiveBody: 1024,
  buttonTitle: 20,
  buttonCount: 3,
  buttonId: 256,
  headerText: 60,
  footerText: 60,
  listButton: 20,
  listRows: 10,
  listRowTitle: 24,
  listRowDescription: 72,
  caption: 1024,
} as const;

type FetchFn = typeof fetch;

/** Media is only ever fetched from Meta's CDNs (defence against SSRF via a spoofed URL). */
const MEDIA_HOST_SUFFIXES = ['.fbsbx.com', '.facebook.com', '.whatsapp.net', '.fbcdn.net', '.whatsapp.com'];
export function isAllowedMediaHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return MEDIA_HOST_SUFFIXES.some((s) => h.endsWith(s));
}

interface MetaErrorBody {
  error?: { message?: string; type?: string; code?: number; error_subcode?: number; fbtrace_id?: string };
}

/**
 * Meta WhatsApp Cloud API (Graph API) implementation.
 * Never logs message content, tokens or phone numbers.
 */
export class MetaCloudWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'meta';
  private readonly accessToken: string;
  private readonly phoneNumberId: string;

  constructor(
    private readonly config: WhatsAppConfig,
    private readonly logger: Logger,
    private readonly fetchFn: FetchFn = fetch,
  ) {
    if (!config.accessToken || !config.phoneNumberId) {
      throw new Error(
        'MetaCloudWhatsAppProvider requires WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID',
      );
    }
    this.accessToken = config.accessToken;
    this.phoneNumberId = config.phoneNumberId;
  }

  async send(to: string, message: OutboundMessage): Promise<SendResult> {
    const body = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      ...toMetaPayload(message),
    };
    const res = await this.request<{ messages?: { id?: string }[] }>(
      'POST',
      `/${this.phoneNumberId}/messages`,
      JSON.stringify(body),
      { 'content-type': 'application/json' },
    );
    const id = res.messages?.[0]?.id;
    if (!id) {
      // Accepted HTTP status without a message id is not proof of acceptance.
      throw new WhatsAppApiError('send response missing message id', 200, 'NO_MESSAGE_ID', true);
    }
    return { waMessageId: id };
  }

  async markRead(waMessageId: string): Promise<void> {
    await this.request(
      'POST',
      `/${this.phoneNumberId}/messages`,
      JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: waMessageId }),
      { 'content-type': 'application/json' },
    );
  }

  async uploadMedia(data: Buffer, mimeType: string, filename: string): Promise<{ mediaId: string }> {
    const form = new FormData();
    form.append('messaging_product', 'whatsapp');
    form.append('type', mimeType);
    form.append('file', new Blob([new Uint8Array(data)], { type: mimeType }), filename);
    const res = await this.request<{ id?: string }>('POST', `/${this.phoneNumberId}/media`, form);
    if (!res.id) throw new WhatsAppApiError('upload response missing media id', 200, 'NO_MEDIA_ID', true);
    return { mediaId: res.id };
  }

  async downloadMedia(mediaId: string, maxBytes: number): Promise<DownloadedMedia> {
    const meta = await this.request<{
      url?: string;
      mime_type?: string;
      sha256?: string;
      file_size?: number;
    }>('GET', `/${encodeURIComponent(mediaId)}`);
    if (!meta.url || !meta.mime_type) {
      throw new WhatsAppApiError('media metadata incomplete', 200, 'MEDIA_METADATA', false);
    }
    if (meta.file_size !== undefined && meta.file_size > maxBytes) {
      throw new WhatsAppApiError(`media exceeds ${maxBytes} bytes`, 200, 'MEDIA_TOO_LARGE', false);
    }
    // Media URLs are only valid with the bearer token and must stay on Meta's CDN.
    const url = new URL(meta.url);
    if (url.protocol !== 'https:' || !isAllowedMediaHost(url.hostname)) {
      throw new WhatsAppApiError('unexpected media url', 200, 'MEDIA_URL', false);
    }

    const res = await this.rawFetch(url.toString(), { method: 'GET' });
    if (!res.ok) throw await toApiError(res);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new WhatsAppApiError(`media exceeds ${maxBytes} bytes`, 200, 'MEDIA_TOO_LARGE', false);
    }
    return { id: mediaId, mimeType: meta.mime_type, sha256: meta.sha256, fileSize: buf.length, data: buf };
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: string | FormData,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const url = `${this.config.graphBaseUrl}/${this.config.apiVersion}${path}`;
    const res = await this.rawFetch(url, { method, headers, ...(body !== undefined && { body }) });
    if (!res.ok) throw await toApiError(res);
    return (await res.json()) as T;
  }

  private async rawFetch(
    url: string,
    init: { method: string; headers?: Record<string, string>; body?: string | FormData },
  ): Promise<Response> {
    const started = performance.now();
    try {
      const res = await this.fetchFn(url, {
        ...init,
        headers: { ...init.headers, authorization: `Bearer ${this.accessToken}` },
        signal: AbortSignal.timeout(this.config.httpTimeoutMs),
      });
      this.logger.debug(
        { method: init.method, status: res.status, ms: Math.round(performance.now() - started) },
        'graph api call',
      );
      return res;
    } catch (err) {
      // Network error / timeout - always transient.
      throw new WhatsAppApiError('graph api request failed', undefined, 'NETWORK', true, { cause: err });
    }
  }
}

async function toApiError(res: Response): Promise<WhatsAppApiError> {
  let parsed: MetaErrorBody = {};
  try {
    parsed = (await res.json()) as MetaErrorBody;
  } catch {
    // non-JSON body - fall back to status only
  }
  const code = parsed.error?.code !== undefined ? String(parsed.error.code) : undefined;
  const retryable =
    res.status === 429 || res.status >= 500 || (code !== undefined && RETRYABLE_META_CODES.has(code));
  // Meta error messages describe the request, not user content - safe to keep.
  const message = parsed.error?.message ?? `graph api returned HTTP ${res.status}`;
  return new WhatsAppApiError(message, res.status, code, retryable);
}

function assertMax(value: string, max: number, field: string): void {
  if (value.length === 0)
    throw new WhatsAppApiError(`${field} must not be empty`, undefined, 'VALIDATION', false);
  if (value.length > max) {
    throw new WhatsAppApiError(`${field} exceeds ${max} characters`, undefined, 'VALIDATION', false);
  }
}

/** Maps the provider-neutral message to the Graph API payload. Exported for tests. */
export function toMetaPayload(message: OutboundMessage): Record<string, unknown> {
  switch (message.kind) {
    case 'text':
      assertMax(message.body, LIMITS.textBody, 'text body');
      return { type: 'text', text: { body: message.body, preview_url: message.previewUrl ?? false } };

    case 'buttons': {
      assertMax(message.body, LIMITS.interactiveBody, 'interactive body');
      if (message.buttons.length < 1 || message.buttons.length > LIMITS.buttonCount) {
        throw new WhatsAppApiError('1-3 buttons required', undefined, 'VALIDATION', false);
      }
      for (const b of message.buttons) {
        assertMax(b.title, LIMITS.buttonTitle, 'button title');
        assertMax(b.id, LIMITS.buttonId, 'button id');
      }
      return {
        type: 'interactive',
        interactive: {
          type: 'button',
          ...(message.header && { header: { type: 'text', text: clip(message.header, LIMITS.headerText) } }),
          body: { text: message.body },
          ...(message.footer && { footer: { text: clip(message.footer, LIMITS.footerText) } }),
          action: {
            buttons: message.buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title } })),
          },
        },
      };
    }

    case 'list': {
      assertMax(message.body, LIMITS.interactiveBody, 'interactive body');
      assertMax(message.buttonLabel, LIMITS.listButton, 'list button label');
      const rowCount = message.sections.reduce((n, s) => n + s.rows.length, 0);
      if (rowCount < 1 || rowCount > LIMITS.listRows) {
        throw new WhatsAppApiError('1-10 list rows required', undefined, 'VALIDATION', false);
      }
      return {
        type: 'interactive',
        interactive: {
          type: 'list',
          ...(message.header && { header: { type: 'text', text: clip(message.header, LIMITS.headerText) } }),
          body: { text: message.body },
          ...(message.footer && { footer: { text: clip(message.footer, LIMITS.footerText) } }),
          action: {
            button: message.buttonLabel,
            sections: message.sections.map((s) => ({
              title: clip(s.title, LIMITS.listRowTitle),
              rows: s.rows.map((r) => {
                assertMax(r.title, LIMITS.listRowTitle, 'list row title');
                return {
                  id: r.id,
                  title: r.title,
                  ...(r.description && { description: clip(r.description, LIMITS.listRowDescription) }),
                };
              }),
            })),
          },
        },
      };
    }

    case 'template': {
      const components: Record<string, unknown>[] = [];
      if (message.bodyParameters.length > 0) {
        components.push({
          type: 'body',
          parameters: message.bodyParameters.map((text) => ({ type: 'text', text })),
        });
      }
      for (const [index, payload] of (message.buttonPayloads ?? []).entries()) {
        assertMax(payload, LIMITS.buttonId, 'button payload');
        components.push({
          type: 'button',
          sub_type: 'quick_reply',
          index: String(index),
          parameters: [{ type: 'payload', payload }],
        });
      }
      return {
        type: 'template',
        template: {
          name: message.name,
          language: { code: message.languageCode },
          ...(components.length > 0 && { components }),
        },
      };
    }

    case 'document':
      if (message.caption) assertMax(message.caption, LIMITS.caption, 'document caption');
      return {
        type: 'document',
        document: {
          id: message.mediaId,
          filename: message.filename,
          ...(message.caption && { caption: message.caption }),
        },
      };
  }
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}
