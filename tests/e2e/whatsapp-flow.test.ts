import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { createContainer, type Container } from '../../src/container.js';
import { startWorkers, type RunningWorkers } from '../../src/jobs/workers.js';
import { BUTTON_IDS } from '../../src/modules/conversation/replies.js';
import { HealthService } from '../../src/modules/health/health.service.js';
import { createWhatsAppWebhookRouter } from '../../src/modules/whatsapp/webhook.controller.js';
import { MockWhatsAppProvider } from '../../src/modules/whatsapp/mock.provider.js';
import { WhatsAppApiError } from '../../src/modules/whatsapp/whatsapp.provider.js';
import { hasDbAndRedis, integrationEnv, waitFor } from '../helpers/integration-env.js';
import { silentLogger } from '../helpers/test-logger.js';
import {
  buttonReply,
  randomWaId,
  signed,
  statusEvent,
  textMessage,
  wamid,
  webhookBody,
} from '../helpers/webhook-fixtures.js';

/**
 * Full pipeline with real PostgreSQL + Redis + BullMQ and the mock WhatsApp
 * provider: signed webhook -> API -> queue -> worker -> conversation ->
 * outbound queue -> provider -> status webhook.
 *
 *   TEST_DATABASE_URL=... TEST_REDIS_URL=redis://localhost:6379 npx vitest run tests/e2e
 */
describe.skipIf(!hasDbAndRedis)('WhatsApp end-to-end (PostgreSQL + Redis)', () => {
  let c: Container;
  let workers: RunningWorkers;
  let app: Express;
  let provider: MockWhatsAppProvider;
  const waIds: string[] = [];

  const newWaId = () => {
    const id = randomWaId();
    waIds.push(id);
    return id;
  };

  const deliver = async (body: unknown, signature?: string) => {
    const { raw, signature: sig } = signed(body);
    return request(app)
      .post('/webhooks/whatsapp')
      .set('content-type', 'application/json')
      .set('x-hub-signature-256', signature ?? sig)
      .send(raw);
  };

  const sentTo = (waId: string) => provider.sent.filter((s) => s.to === waId);
  const bodiesTo = (waId: string) =>
    sentTo(waId).map(({ message }) => ('body' in message ? message.body : `[${message.kind}]`));

  const inboundRow = (waMessageId: string) => c.db.whatsAppMessage.findUnique({ where: { waMessageId } });

  /** Wait until the message is processed AND all its replies were accepted by the provider. */
  const settled = async (waMessageId: string) => {
    const row = await waitFor(async () => {
      const r = await inboundRow(waMessageId);
      return r && ['PROCESSED', 'IGNORED', 'FAILED'].includes(r.status) ? r : null;
    });
    await waitFor(async () => {
      const pending = await c.db.whatsAppMessage.count({
        where: { direction: 'OUTBOUND', status: 'QUEUED', metadata: { path: ['replyTo'], equals: row.id } },
      });
      return pending === 0;
    });
    return row;
  };

  beforeAll(async () => {
    const env = integrationEnv({ USER_RATE_LIMIT_PER_MINUTE: '6' });
    provider = new MockWhatsAppProvider(silentLogger);
    c = createContainer(env, silentLogger, { provider });
    workers = startWorkers(c, { concurrency: 5, recoveryIntervalMs: 500 });
    const router = createWhatsAppWebhookRouter(
      c.webhook,
      {
        appSecret: env.WHATSAPP_APP_SECRET,
        verifyToken: env.WHATSAPP_VERIFY_TOKEN,
        rateLimitPerMinute: 10_000,
      },
      silentLogger,
    );
    app = createApp({
      logger: silentLogger,
      health: new HealthService(c.healthChecks, 'e2e'),
      trustProxyHops: 0,
      webhookRouter: router,
    });
  });

  beforeEach(() => provider.reset());

  afterAll(async () => {
    await workers?.close();
    if (c) {
      await Promise.all([
        c.queues.inbound.obliterate({ force: true }),
        c.queues.outbound.obliterate({ force: true }),
        c.queues.status.obliterate({ force: true }),
      ]);
      await c.db.whatsAppMessage.deleteMany({ where: { peerWaId: { in: waIds } } });
      await c.db.user.deleteMany({ where: { waId: { in: waIds } } });
      await c.close();
    }
  });

  it('readiness reports database and redis up', async () => {
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(200);
    expect(
      res.body.dependencies.map((d: { name: string; status: string }) => `${d.name}:${d.status}`),
    ).toEqual(['database:up', 'redis:up']);
  });

  it('registers a new user on first message and asks for consent', async () => {
    const from = newWaId();
    const id = wamid();
    const res = await deliver(
      webhookBody({ messages: [textMessage(from, 'hi', { id })], name: 'Asha Verma' }),
    );
    expect(res.status).toBe(200);

    const row = await settled(id);
    expect(row.status).toBe('PROCESSED');
    const user = await c.db.user.findUnique({ where: { waId: from } });
    expect(user).toMatchObject({
      phoneNumber: `+${from}`,
      fullName: 'Asha Verma',
      currency: 'INR',
      consentVersion: null,
    });
    expect(row.userId).toBe(user!.id);
    expect(user!.lastInboundAt).not.toBeNull();

    expect(sentTo(from)).toHaveLength(1);
    expect(sentTo(from)[0]!.message.kind).toBe('buttons');
    expect(bodiesTo(from)[0]).toContain('Hi Asha!');
    expect(provider.read).toContain(id);

    const out = await c.db.whatsAppMessage.findFirst({ where: { peerWaId: from, direction: 'OUTBOUND' } });
    expect(out).toMatchObject({
      status: 'ACCEPTED',
      waMessageId: sentTo(from)[0]!.waMessageId,
      userId: user!.id,
    });
  });

  it('completes consent via button and then answers commands', async () => {
    const from = newWaId();
    const m1 = wamid();
    await deliver(webhookBody({ messages: [textMessage(from, 'hello', { id: m1 })] }));
    await settled(m1);

    const m2 = wamid();
    await deliver(
      webhookBody({ messages: [buttonReply(from, BUTTON_IDS.consentAccept, 'I agree', { id: m2 })] }),
    );
    await settled(m2);
    const user = await c.db.user.findUniqueOrThrow({ where: { waId: from } });
    expect(user.consentVersion).not.toBeNull();
    expect(await c.db.auditLog.count({ where: { userId: user.id, actor: 'USER' } })).toBe(1);

    const m3 = wamid();
    await deliver(webhookBody({ messages: [textMessage(from, '/help', { id: m3 })] }));
    await settled(m3);

    const m4 = wamid();
    await deliver(webhookBody({ messages: [textMessage(from, 'Spent 200 on lunch', { id: m4 })] }));
    await settled(m4);

    const bodies = bodiesTo(from);
    expect(bodies).toHaveLength(4);
    expect(bodies[1]).toContain("You're all set");
    expect(bodies[2]).toContain('/balance');
    expect(bodies[3]).toContain('Expense recorded successfully');
    expect(bodies[3]).toContain('₹200');
    expect(bodies[3]).toContain('Food');
    const txs = await c.db.transaction.findMany({ where: { userId: user.id } });
    expect(txs).toHaveLength(1);
    expect(txs[0]!.amount.toString()).toBe('200');
  });

  it('ignores duplicate webhook deliveries of the same message', async () => {
    const from = newWaId();
    const id = wamid();
    const body = webhookBody({ messages: [textMessage(from, 'hi', { id })] });
    await Promise.all([deliver(body), deliver(body), deliver(body)]);
    await settled(id);
    await deliver(body); // late redelivery after processing
    await new Promise((r) => setTimeout(r, 300));

    expect(await c.db.whatsAppMessage.count({ where: { waMessageId: id } })).toBe(1);
    expect(sentTo(from)).toHaveLength(1);
  });

  it('processes several messages from one user in order', async () => {
    const from = newWaId();
    const t = Math.floor(Date.now() / 1000);
    const ids = [wamid(), wamid(), wamid()];
    // Arrive in one webhook, deliberately listed newest first.
    await deliver(
      webhookBody({
        messages: [
          textMessage(from, '/privacy', { id: ids[2]!, ts: t + 2 }),
          textMessage(from, '/report', { id: ids[1]!, ts: t + 1 }),
          textMessage(from, 'hi', { id: ids[0]!, ts: t }),
        ],
      }),
    );
    for (const id of ids) await settled(id);
    const rows = await Promise.all(ids.map((id) => inboundRow(id)));
    const outbound = await c.db.whatsAppMessage.findMany({
      where: { peerWaId: from, direction: 'OUTBOUND' },
      orderBy: { createdAt: 'asc' },
    });
    const order = outbound.map((o) => (o.metadata as Record<string, string>).replyTo);
    expect(order).toEqual(rows.map((r) => r!.id));
  });

  it('rejects unsigned webhooks without storing anything', async () => {
    const from = newWaId();
    const id = wamid();
    const res = await deliver(
      webhookBody({ messages: [textMessage(from, 'hi', { id })] }),
      `sha256=${'0'.repeat(64)}`,
    );
    expect(res.status).toBe(401);
    expect(await inboundRow(id)).toBeNull();
    expect(await c.db.user.findUnique({ where: { waId: from } })).toBeNull();
  });

  it('applies delivery status webhooks to outbound messages', async () => {
    const from = newWaId();
    const id = wamid();
    await deliver(webhookBody({ messages: [textMessage(from, 'hi', { id })] }));
    await settled(id);
    const wa = sentTo(from)[0]!.waMessageId;

    await deliver(webhookBody({ statuses: [statusEvent(wa, 'delivered', from)] }));
    await waitFor(
      async () =>
        (await c.db.whatsAppMessage.findUnique({ where: { waMessageId: wa } }))?.status === 'DELIVERED',
    );
    await deliver(webhookBody({ statuses: [statusEvent(wa, 'sent', from)] })); // stale, out of order
    await deliver(webhookBody({ statuses: [statusEvent(wa, 'read', from)] }));
    await waitFor(
      async () => (await c.db.whatsAppMessage.findUnique({ where: { waMessageId: wa } }))?.status === 'READ',
    );
  });

  it('retries transient send failures and records ACCEPTED only after success', async () => {
    const from = newWaId();
    const id = wamid();
    provider.failNext(new WhatsAppApiError('Rate limit hit', 429, '130429', true));
    await deliver(webhookBody({ messages: [textMessage(from, 'hi', { id })] }));
    const row = await waitFor(() => inboundRow(id).then((r) => (r?.status === 'PROCESSED' ? r : null)));
    const out = await waitFor(async () => {
      const o = await c.db.whatsAppMessage.findFirst({ where: { peerWaId: from, direction: 'OUTBOUND' } });
      return o?.status === 'ACCEPTED' ? o : null;
    }, 10_000);
    expect(out.waMessageId).toBe(sentTo(from)[0]!.waMessageId);
    expect(row.status).toBe('PROCESSED');
    expect(sentTo(from)).toHaveLength(1);
  });

  it('marks a reply FAILED (no retries) on a permanent API error', async () => {
    const from = newWaId();
    const id = wamid();
    provider.failNext(new WhatsAppApiError('Re-engagement message', 400, '131047', false));
    await deliver(webhookBody({ messages: [textMessage(from, 'hi', { id })] }));
    const out = await waitFor(async () => {
      const o = await c.db.whatsAppMessage.findFirst({ where: { peerWaId: from, direction: 'OUTBOUND' } });
      return o?.status === 'FAILED' ? o : null;
    });
    expect(out.errorCode).toBe('131047');
    expect(sentTo(from)).toHaveLength(0);
  });

  it('rate limits a flooding user: one "slow down" reply, then silence', async () => {
    // The limiter uses fixed one-minute windows; don't straddle a boundary.
    const sec = new Date().getSeconds();
    if (sec > 50) await new Promise((r) => setTimeout(r, (61 - sec) * 1000));
    const from = newWaId();
    const t = Math.floor(Date.now() / 1000);
    const ids = Array.from({ length: 9 }, () => wamid());
    await deliver(
      webhookBody({ messages: ids.map((id, i) => textMessage(from, `/help ${i}`, { id, ts: t + i })) }),
    );
    for (const id of ids) await settled(id);

    const statuses = await Promise.all(ids.map(async (id) => (await inboundRow(id))!.status));
    expect(statuses.filter((s) => s === 'PROCESSED')).toHaveLength(6);
    expect(statuses.filter((s) => s === 'IGNORED')).toHaveLength(3);
    const bodies = bodiesTo(from);
    expect(bodies).toHaveLength(7);
    expect(bodies.filter((b) => b.includes('very quickly'))).toHaveLength(1);
  });

  it('recovers a message that was stored but never enqueued', async () => {
    const from = newWaId();
    const id = wamid();
    // Simulate "DB insert succeeded, Redis enqueue failed".
    await c.messages.insertInbound({
      waMessageId: id,
      fromWaId: from,
      profileName: undefined,
      timestamp: new Date(),
      type: 'TEXT',
      text: 'hi',
      reply: undefined,
      media: undefined,
      contextWaMessageId: undefined,
      rawType: 'text',
    });
    await c.db.whatsAppMessage.update({
      where: { waMessageId: id },
      data: { createdAt: new Date(Date.now() - 120_000) },
    });
    const row = await settled(id);
    expect(row.status).toBe('PROCESSED');
    expect(sentTo(from)).toHaveLength(1);
  });
});
