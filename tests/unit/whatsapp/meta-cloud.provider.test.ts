import { describe, expect, it } from 'vitest';
import type { WhatsAppConfig } from '../../../src/config/whatsapp.js';
import {
  MetaCloudWhatsAppProvider,
  toMetaPayload,
} from '../../../src/modules/whatsapp/meta-cloud.provider.js';
import { WhatsAppApiError } from '../../../src/modules/whatsapp/whatsapp.provider.js';
import { silentLogger } from '../../helpers/test-logger.js';

const config: WhatsAppConfig = {
  provider: 'meta',
  accessToken: 'EAAG-test-token',
  phoneNumberId: '1234567890',
  businessAccountId: undefined,
  verifyToken: 'v',
  appSecret: 's',
  apiVersion: 'v23.0',
  graphBaseUrl: 'https://graph.test',
  maxSendsPerSecond: 10,
  httpTimeoutMs: 1000,
  mockOutboxFile: undefined,
};

interface Call {
  url: string;
  init: RequestInit;
}

function fakeFetch(responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error('no more fake responses');
    if (next instanceof Error) throw next;
    return next;
  }) as typeof fetch;
  return { fn, calls };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function captureError(p: Promise<unknown>): Promise<WhatsAppApiError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof WhatsAppApiError) return e;
    throw e;
  }
  throw new Error('expected WhatsAppApiError');
}

describe('MetaCloudWhatsAppProvider', () => {
  it('requires a token and phone number id', () => {
    expect(
      () => new MetaCloudWhatsAppProvider({ ...config, accessToken: undefined }, silentLogger),
    ).toThrow();
  });

  it('sends a text message to the versioned messages endpoint with bearer auth', async () => {
    const { fn, calls } = fakeFetch([json(200, { messages: [{ id: 'wamid.OK' }] })]);
    const p = new MetaCloudWhatsAppProvider(config, silentLogger, fn);
    const res = await p.send('919876543210', { kind: 'text', body: 'Hello' });

    expect(res).toEqual({ waMessageId: 'wamid.OK' });
    expect(calls[0]!.url).toBe('https://graph.test/v23.0/1234567890/messages');
    expect(calls[0]!.init.method).toBe('POST');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer EAAG-test-token');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '919876543210',
      type: 'text',
      text: { body: 'Hello', preview_url: false },
    });
  });

  it('treats a 200 without a message id as a (retryable) failure, not a success', async () => {
    const { fn } = fakeFetch([json(200, { messages: [] })]);
    const err = await captureError(
      new MetaCloudWhatsAppProvider(config, silentLogger, fn).send('91999', { kind: 'text', body: 'x' }),
    );
    expect(err.code).toBe('NO_MESSAGE_ID');
  });

  it.each([
    [429, { error: { code: 130429, message: 'Rate limit hit' } }, true, '130429'],
    [400, { error: { code: 131056, message: 'Pair rate limit' } }, true, '131056'],
    [500, { error: { code: 2, message: 'Temporarily unavailable' } }, true, '2'],
    [503, 'not json', true, undefined],
    [400, { error: { code: 100, message: 'Invalid parameter' } }, false, '100'],
    [400, { error: { code: 131047, message: 'Re-engagement message' } }, false, '131047'],
    [401, { error: { code: 190, message: 'Token expired' } }, false, '190'],
  ])('maps HTTP %i / %j to retryable=%s', async (status, body, retryable, code) => {
    const res = typeof body === 'string' ? new Response(body, { status }) : json(status, body);
    const { fn } = fakeFetch([res]);
    const err = await captureError(
      new MetaCloudWhatsAppProvider(config, silentLogger, fn).send('91999', { kind: 'text', body: 'x' }),
    );
    expect(err.retryable).toBe(retryable);
    expect(err.code).toBe(code);
    expect(err.httpStatus).toBe(status);
  });

  it('maps network errors and timeouts to retryable errors', async () => {
    const { fn } = fakeFetch([new TypeError('fetch failed')]);
    const err = await captureError(
      new MetaCloudWhatsAppProvider(config, silentLogger, fn).send('91999', { kind: 'text', body: 'x' }),
    );
    expect(err).toMatchObject({ retryable: true, code: 'NETWORK' });
  });

  it('never includes the access token in error messages', async () => {
    const { fn } = fakeFetch([json(401, { error: { code: 190, message: 'Invalid OAuth access token' } })]);
    const err = await captureError(
      new MetaCloudWhatsAppProvider(config, silentLogger, fn).send('91999', { kind: 'text', body: 'x' }),
    );
    expect(err.message).not.toContain('EAAG-test-token');
  });

  it('marks a message as read', async () => {
    const { fn, calls } = fakeFetch([json(200, { success: true })]);
    await new MetaCloudWhatsAppProvider(config, silentLogger, fn).markRead('wamid.IN');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: 'wamid.IN',
    });
  });

  it('uploads media as multipart form data', async () => {
    const { fn, calls } = fakeFetch([json(200, { id: 'MEDIA_1' })]);
    const res = await new MetaCloudWhatsAppProvider(config, silentLogger, fn).uploadMedia(
      Buffer.from('PK...'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'December_2026_Financial_Report.xlsx',
    );
    expect(res).toEqual({ mediaId: 'MEDIA_1' });
    expect(calls[0]!.url).toBe('https://graph.test/v23.0/1234567890/media');
    const form = calls[0]!.init.body as FormData;
    expect(form.get('messaging_product')).toBe('whatsapp');
    expect((form.get('file') as File).name).toBe('December_2026_Financial_Report.xlsx');
  });

  it('downloads media in two steps (metadata, then authenticated binary)', async () => {
    const { fn, calls } = fakeFetch([
      json(200, {
        url: 'https://lookaside.fbsbx.com/m1',
        mime_type: 'image/jpeg',
        sha256: 'abc',
        file_size: 4,
      }),
      new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
    ]);
    const media = await new MetaCloudWhatsAppProvider(config, silentLogger, fn).downloadMedia('m1', 1024);
    expect(media).toMatchObject({ id: 'm1', mimeType: 'image/jpeg', sha256: 'abc', fileSize: 4 });
    expect([...media.data]).toEqual([1, 2, 3, 4]);
    expect(calls[1]!.url).toBe('https://lookaside.fbsbx.com/m1');
    expect((calls[1]!.init.headers as Record<string, string>).authorization).toBe('Bearer EAAG-test-token');
  });

  it('refuses media larger than the limit and non-https media urls', async () => {
    const big = fakeFetch([json(200, { url: 'https://x.test/m', mime_type: 'image/jpeg', file_size: 5000 })]);
    expect(
      (
        await captureError(
          new MetaCloudWhatsAppProvider(config, silentLogger, big.fn).downloadMedia('m', 1000),
        )
      ).code,
    ).toBe('MEDIA_TOO_LARGE');
    const foreign = fakeFetch([
      json(200, { url: 'https://169.254.169.254/latest/meta-data', mime_type: 'image/jpeg' }),
    ]);
    expect(
      (
        await captureError(
          new MetaCloudWhatsAppProvider(config, silentLogger, foreign.fn).downloadMedia('m', 1000),
        )
      ).code,
    ).toBe('MEDIA_URL');
    const insecure = fakeFetch([json(200, { url: 'http://lookaside.fbsbx.com/m', mime_type: 'image/jpeg' })]);
    expect(
      (
        await captureError(
          new MetaCloudWhatsAppProvider(config, silentLogger, insecure.fn).downloadMedia('m', 1000),
        )
      ).code,
    ).toBe('MEDIA_URL');
  });
});

describe('toMetaPayload', () => {
  it('builds reply-button interactive messages', () => {
    expect(
      toMetaPayload({
        kind: 'buttons',
        body: 'Record ₹200 for Food?',
        buttons: [
          { id: 'yes', title: 'Yes' },
          { id: 'no', title: 'No' },
        ],
      }),
    ).toEqual({
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: 'Record ₹200 for Food?' },
        action: {
          buttons: [
            { type: 'reply', reply: { id: 'yes', title: 'Yes' } },
            { type: 'reply', reply: { id: 'no', title: 'No' } },
          ],
        },
      },
    });
  });

  it('rejects payloads that WhatsApp would reject (non-retryable)', () => {
    const cases = [
      { kind: 'text' as const, body: '' },
      { kind: 'text' as const, body: 'x'.repeat(4097) },
      { kind: 'buttons' as const, body: 'b', buttons: [{ id: 'a', title: 'x'.repeat(21) }] },
      { kind: 'buttons' as const, body: 'b', buttons: [] },
      {
        kind: 'buttons' as const,
        body: 'b',
        buttons: [1, 2, 3, 4].map((i) => ({ id: `${i}`, title: `${i}` })),
      },
    ];
    for (const c of cases) {
      try {
        toMetaPayload(c);
        throw new Error('expected rejection');
      } catch (e) {
        expect(e).toBeInstanceOf(WhatsAppApiError);
        expect((e as WhatsAppApiError).retryable).toBe(false);
      }
    }
  });

  it('builds template and document payloads', () => {
    expect(
      toMetaPayload({
        kind: 'template',
        name: 'daily_summary',
        languageCode: 'en',
        bodyParameters: ['₹500'],
      }),
    ).toEqual({
      type: 'template',
      template: {
        name: 'daily_summary',
        language: { code: 'en' },
        components: [{ type: 'body', parameters: [{ type: 'text', text: '₹500' }] }],
      },
    });
    expect(
      toMetaPayload({ kind: 'document', mediaId: 'M', filename: 'r.xlsx', caption: 'Your report' }),
    ).toEqual({
      type: 'document',
      document: { id: 'M', filename: 'r.xlsx', caption: 'Your report' },
    });
  });
});
