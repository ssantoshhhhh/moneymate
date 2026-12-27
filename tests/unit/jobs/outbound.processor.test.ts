import { UnrecoverableError, type Job } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import { OutboundProcessor } from '../../../src/jobs/processors/outbound.processor.js';
import type { OutboundJobData } from '../../../src/jobs/queues.js';
import type { MessageRepository } from '../../../src/modules/whatsapp/message.repository.js';
import { MockWhatsAppProvider } from '../../../src/modules/whatsapp/mock.provider.js';
import { WhatsAppApiError } from '../../../src/modules/whatsapp/whatsapp.provider.js';
import { silentLogger } from '../../helpers/test-logger.js';

function setup(status = 'QUEUED') {
  const repo = {
    findById: vi.fn(async () => ({ id: 'o1', status })),
    markOutboundAccepted: vi.fn(async () => {}),
    markOutboundFailed: vi.fn(async () => {}),
  };
  const provider = new MockWhatsAppProvider(silentLogger);
  const proc = new OutboundProcessor(repo as unknown as MessageRepository, provider, silentLogger);
  const job = (attemptsMade = 0) =>
    ({
      data: { messageId: 'o1', to: '919876543210', message: { kind: 'text', body: 'hi' } },
      opts: { attempts: 5 },
      attemptsMade,
    }) as unknown as Job<OutboundJobData>;
  return { repo, provider, proc, job };
}

describe('OutboundProcessor', () => {
  it('records ACCEPTED with the wamid returned by the API', async () => {
    const { repo, provider, proc, job } = setup();
    expect(await proc.process(job())).toBe('sent');
    expect(repo.markOutboundAccepted).toHaveBeenCalledWith('o1', provider.sent[0]!.waMessageId);
  });

  it('skips messages that are no longer QUEUED (idempotent retries)', async () => {
    const { provider, proc, job } = setup('ACCEPTED');
    expect(await proc.process(job())).toBe('already_sent');
    expect(provider.sent).toHaveLength(0);
  });

  it('rethrows transient errors for retry without marking FAILED', async () => {
    const { repo, provider, proc, job } = setup();
    provider.failNext(new WhatsAppApiError('rate limited', 429, '130429', true));
    await expect(proc.process(job(0))).rejects.toBeInstanceOf(WhatsAppApiError);
    expect(repo.markOutboundFailed).not.toHaveBeenCalled();
  });

  it('marks FAILED after the last transient attempt', async () => {
    const { repo, provider, proc, job } = setup();
    provider.failNext(new WhatsAppApiError('unavailable', 503, '2', true));
    await expect(proc.process(job(4))).rejects.toBeInstanceOf(WhatsAppApiError);
    expect(repo.markOutboundFailed).toHaveBeenCalledWith('o1', '2', 'unavailable');
  });

  it('fails permanently (no retries) on non-retryable errors', async () => {
    const { repo, provider, proc, job } = setup();
    provider.failNext(new WhatsAppApiError('Re-engagement message', 400, '131047', false));
    await expect(proc.process(job(0))).rejects.toBeInstanceOf(UnrecoverableError);
    expect(repo.markOutboundFailed).toHaveBeenCalledWith('o1', '131047', 'Re-engagement message');
  });

  it('treats a payload WhatsApp would reject as non-retryable', async () => {
    const { repo, proc } = setup();
    const bad = {
      data: {
        messageId: 'o1',
        to: '91',
        message: { kind: 'buttons', body: 'b', buttons: [{ id: 'x', title: 'x'.repeat(30) }] },
      },
      opts: { attempts: 5 },
      attemptsMade: 0,
    } as unknown as Job<OutboundJobData>;
    await expect(proc.process(bad)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(repo.markOutboundFailed).toHaveBeenCalledWith(
      'o1',
      'VALIDATION',
      expect.stringContaining('button title'),
    );
  });
});
