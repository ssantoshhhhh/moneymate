import { describe, expect, it, vi } from 'vitest';
import type { DatabaseClient } from '../../../src/config/database.js';
import type { Queues } from '../../../src/jobs/queues.js';
import type { MessageRepository } from '../../../src/modules/whatsapp/message.repository.js';
import { MessageSender, SERVICE_WINDOW_MS } from '../../../src/modules/whatsapp/message-sender.js';
import { silentLogger } from '../../helpers/test-logger.js';

const NOW = Date.parse('2026-12-27T10:00:00Z');

function setup(existingReply: string | null = null) {
  const add = vi.fn(async () => ({}));
  const repo = {
    createOutbound: vi.fn(async ({ message }: { message: { kind: string } }) => ({
      id: `o-${message.kind}`,
      metadata: { kind: message.kind },
    })),
    markOutboundFailed: vi.fn(async () => {}),
  };
  const db = {
    whatsAppMessage: {
      findFirst: vi.fn(async () => (existingReply ? { id: existingReply } : null)),
      update: vi.fn(async () => ({})),
    },
  };
  const sender = new MessageSender(
    db as unknown as DatabaseClient,
    repo as unknown as MessageRepository,
    { outbound: { add } } as unknown as Pick<Queues, 'outbound'>,
    silentLogger,
    () => NOW,
  );
  return { sender, add, repo, db };
}

const recipient = (lastInboundAgoMs: number | null) => ({
  id: 'u1',
  waId: '919876543210',
  lastInboundAt: lastInboundAgoMs === null ? null : new Date(NOW - lastInboundAgoMs),
});

describe('MessageSender', () => {
  it('queues free-form messages inside the 24h window', async () => {
    const { sender, add } = setup();
    const res = await sender.send(recipient(60_000), { kind: 'text', body: 'hi' });
    expect(res.status).toBe('queued');
    expect(add).toHaveBeenCalledWith(
      'send',
      { messageId: 'o-text', to: '919876543210', message: { kind: 'text', body: 'hi' } },
      expect.objectContaining({ jobId: 'out-o-text', attempts: 5 }),
    );
  });

  it('blocks free-form messages outside the window and records the attempt as FAILED', async () => {
    const { sender, add, repo } = setup();
    const res = await sender.send(recipient(SERVICE_WINDOW_MS + 1), { kind: 'text', body: 'hi' });
    expect(res.status).toBe('blocked_outside_window');
    expect(repo.markOutboundFailed).toHaveBeenCalledWith('o-text', 'OUTSIDE_WINDOW', expect.any(String));
    expect(add).not.toHaveBeenCalled();
  });

  it('treats a user who never messaged as outside the window', async () => {
    const { sender } = setup();
    expect((await sender.send(recipient(null), { kind: 'text', body: 'hi' })).status).toBe(
      'blocked_outside_window',
    );
  });

  it('uses the template fallback outside the window', async () => {
    const { sender, add } = setup();
    const template = {
      kind: 'template' as const,
      name: 'daily_summary',
      languageCode: 'en',
      bodyParameters: ['x'],
    };
    const res = await sender.send(
      recipient(SERVICE_WINDOW_MS * 2),
      { kind: 'text', body: 'hi' },
      { templateFallback: template },
    );
    expect(res.status).toBe('queued');
    expect(add).toHaveBeenCalledWith(
      'send',
      expect.objectContaining({ message: template }),
      expect.anything(),
    );
  });

  it('always allows templates', async () => {
    const { sender } = setup();
    const t = { kind: 'template' as const, name: 'x', languageCode: 'en', bodyParameters: [] };
    expect((await sender.send(recipient(null), t)).status).toBe('queued');
  });

  it('does not send the same reply twice for the same inbound message', async () => {
    const { sender, add } = setup('o-existing');
    const res = await sender.send(
      recipient(1000),
      { kind: 'text', body: 'hi' },
      { replyTo: { inboundId: 'in1', seq: 0 } },
    );
    expect(res).toEqual({ status: 'duplicate', messageId: 'o-existing' });
    expect(add).not.toHaveBeenCalled();
  });

  it('tags replies with their inbound message and position', async () => {
    const { sender, db } = setup();
    await sender.send(
      recipient(1000),
      { kind: 'text', body: 'hi' },
      { replyTo: { inboundId: 'in1', seq: 2 } },
    );
    expect(db.whatsAppMessage.update).toHaveBeenCalledWith({
      where: { id: 'o-text' },
      data: { metadata: { kind: 'text', replyTo: 'in1', replySeq: '2' } },
    });
  });
});
