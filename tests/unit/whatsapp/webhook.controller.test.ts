import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/app.js';
import { HealthService } from '../../../src/modules/health/health.service.js';
import { createWhatsAppWebhookRouter } from '../../../src/modules/whatsapp/webhook.controller.js';
import type { WebhookService } from '../../../src/modules/whatsapp/webhook.service.js';
import { silentLogger } from '../../helpers/test-logger.js';
import { signed, TEST_APP_SECRET, textMessage, webhookBody } from '../../helpers/webhook-fixtures.js';

function build(
  opts: {
    appSecret?: string | undefined;
    verifyToken?: string | undefined;
    limit?: number;
    ingest?: () => Promise<unknown>;
  } = {},
) {
  const ingest = vi.fn(opts.ingest ?? (async () => ({})));
  const service = { ingest } as unknown as WebhookService;
  const router = createWhatsAppWebhookRouter(
    service,
    {
      appSecret: 'appSecret' in opts ? opts.appSecret : TEST_APP_SECRET,
      verifyToken: 'verifyToken' in opts ? opts.verifyToken : 'verify-me',
      rateLimitPerMinute: opts.limit ?? 1000,
    },
    silentLogger,
  );
  const app = createApp({
    logger: silentLogger,
    health: new HealthService([], 'test'),
    trustProxyHops: 0,
    webhookRouter: router,
  });
  return { app, ingest };
}

const post = (app: ReturnType<typeof build>['app'], raw: string, signature?: string) => {
  const r = request(app).post('/webhooks/whatsapp').set('content-type', 'application/json');
  if (signature) r.set('x-hub-signature-256', signature);
  return r.send(raw);
};

describe('GET /webhooks/whatsapp (verification handshake)', () => {
  const q = (token: string, challenge = '1158201444') =>
    `/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=${challenge}`;

  it('echoes the challenge as plain text when the token matches', async () => {
    const res = await request(build().app).get(q('verify-me'));
    expect(res.status).toBe(200);
    expect(res.text).toBe('1158201444');
    expect(res.headers['content-type']).toMatch(/text\/plain/);
  });

  it('rejects a wrong token', async () => {
    expect((await request(build().app).get(q('wrong'))).status).toBe(403);
  });

  it('rejects when no verify token is configured', async () => {
    expect((await request(build({ verifyToken: undefined }).app).get(q('verify-me'))).status).toBe(403);
  });

  it('rejects a challenge that is not a plain token (no reflected content)', async () => {
    expect((await request(build().app).get(q('verify-me', '<script>'))).status).toBe(403);
  });

  it('rejects a wrong mode', async () => {
    const res = await request(build().app).get(
      '/webhooks/whatsapp?hub.mode=unsubscribe&hub.verify_token=verify-me&hub.challenge=1',
    );
    expect(res.status).toBe(403);
  });
});

describe('POST /webhooks/whatsapp', () => {
  const body = webhookBody({ messages: [textMessage('919876543210', 'hi')] });

  it('accepts a correctly signed event and hands it to the service', async () => {
    const { app, ingest } = build();
    const { raw, signature } = signed(body);
    const res = await post(app, raw, signature);
    expect(res.status).toBe(200);
    expect(ingest).toHaveBeenCalledWith(body);
  });

  it('rejects a missing signature with 401 and does not ingest', async () => {
    const { app, ingest } = build();
    const res = await post(app, JSON.stringify(body));
    expect(res.status).toBe(401);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('rejects a signature from another secret', async () => {
    const { app, ingest } = build();
    const { raw, signature } = signed(body, 'attacker-secret');
    expect((await post(app, raw, signature)).status).toBe(401);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('rejects a body altered after signing (signature covers raw bytes)', async () => {
    const { app, ingest } = build();
    const { raw, signature } = signed(body);
    expect((await post(app, raw.replace('hi', 'ho'), signature)).status).toBe(401);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when no app secret is configured', async () => {
    const { app, ingest } = build({ appSecret: undefined });
    const { raw, signature } = signed(body);
    expect((await post(app, raw, signature)).status).toBe(503);
    expect(ingest).not.toHaveBeenCalled();
  });

  it('returns 500 when ingestion fails so Meta redelivers', async () => {
    const { app } = build({
      ingest: async () => {
        throw new Error('db down');
      },
    });
    const { raw, signature } = signed(body);
    const res = await post(app, raw, signature);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('db down');
  });

  it('never rate limits valid signed deliveries', async () => {
    const { app } = build({ limit: 10 });
    const { raw, signature } = signed(body);
    const statuses: number[] = [];
    for (let i = 0; i < 15; i++) statuses.push((await post(app, raw, signature)).status);
    expect(statuses.every((s) => s === 200)).toBe(true);
  });

  it('rate limits floods of rejected requests per IP', async () => {
    const { app } = build({ limit: 10 });
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await post(app, '{}')).status);
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(10)).toEqual([429, 429]);
  });
});
