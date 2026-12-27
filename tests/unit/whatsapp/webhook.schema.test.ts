import { describe, expect, it } from 'vitest';
import { parseWebhook } from '../../../src/modules/whatsapp/webhook.schema.js';
import {
  buttonReply,
  statusEvent,
  TEST_PHONE_NUMBER_ID,
  textMessage,
  webhookBody,
} from '../../helpers/webhook-fixtures.js';

const from = '919876543210';

describe('parseWebhook', () => {
  it('returns null for non-WhatsApp payloads', () => {
    expect(parseWebhook({ object: 'page', entry: [] })).toBeNull();
    expect(parseWebhook('nope')).toBeNull();
    expect(parseWebhook({})).toBeNull();
  });

  it('normalises a text message with profile name and timestamp', () => {
    const msg = textMessage(from, 'Spent 200 on lunch', { id: 'wamid.A', ts: 1_766_750_000 });
    const parsed = parseWebhook(
      webhookBody({ messages: [msg], name: '  Asha Verma ' }),
      TEST_PHONE_NUMBER_ID,
    )!;
    expect(parsed.messages).toHaveLength(1);
    expect(parsed.messages[0]).toMatchObject({
      waMessageId: 'wamid.A',
      fromWaId: from,
      profileName: 'Asha Verma',
      type: 'TEXT',
      text: 'Spent 200 on lunch',
      rawType: 'text',
    });
    expect(parsed.messages[0]!.timestamp.toISOString()).toBe(new Date(1_766_750_000_000).toISOString());
  });

  it('normalises button replies, list replies and template quick replies', () => {
    const list = {
      ...textMessage(from, ''),
      type: 'interactive',
      text: undefined,
      interactive: { type: 'list_reply', list_reply: { id: 'cat:food', title: 'Food' } },
    };
    const tmpl = {
      ...textMessage(from, ''),
      type: 'button',
      text: undefined,
      button: { payload: 'yes', text: 'Yes' },
    };
    const parsed = parseWebhook(
      webhookBody({ messages: [buttonReply(from, 'consent:accept', 'I agree'), list, tmpl] }),
    )!;
    expect(parsed.messages.map((m) => [m.type, m.reply?.id])).toEqual([
      ['INTERACTIVE', 'consent:accept'],
      ['INTERACTIVE', 'cat:food'],
      ['INTERACTIVE', 'yes'],
    ]);
  });

  it('extracts media details for audio and image (incl. sha256 for dedupe)', () => {
    const audio = {
      ...textMessage(from, ''),
      type: 'audio',
      audio: { id: 'm1', mime_type: 'audio/ogg; codecs=opus', sha256: 'h1', voice: true },
    };
    const image = {
      ...textMessage(from, ''),
      type: 'image',
      image: { id: 'm2', mime_type: 'image/jpeg', sha256: 'h2', caption: 'bill' },
    };
    const parsed = parseWebhook(webhookBody({ messages: [audio, image] }))!;
    expect(parsed.messages[0]).toMatchObject({ type: 'AUDIO', media: { id: 'm1', sha256: 'h1' } });
    expect(parsed.messages[1]).toMatchObject({ type: 'IMAGE', media: { id: 'm2', caption: 'bill' } });
  });

  it('maps unknown types to UNSUPPORTED and keeps the raw type', () => {
    const sticker = { ...textMessage(from, ''), type: 'sticker', sticker: { id: 's' } };
    const parsed = parseWebhook(webhookBody({ messages: [sticker] }))!;
    expect(parsed.messages[0]).toMatchObject({ type: 'UNSUPPORTED', rawType: 'sticker' });
  });

  it('skips an invalid message but keeps its valid siblings', () => {
    const bad = { ...textMessage(from, 'x'), from: '+91 98765' };
    const good = textMessage(from, 'ok');
    const parsed = parseWebhook(webhookBody({ messages: [bad, good] }))!;
    expect(parsed.messages.map((m) => m.text)).toEqual(['ok']);
    expect(parsed.skipped).toEqual([{ reason: 'invalid_message', count: 1 }]);
  });

  it('ignores events addressed to a different phone number id', () => {
    const parsed = parseWebhook(
      webhookBody({ messages: [textMessage(from, 'hi')], phoneNumberId: '999' }),
      TEST_PHONE_NUMBER_ID,
    )!;
    expect(parsed.messages).toHaveLength(0);
    expect(parsed.skipped).toEqual([{ reason: 'foreign_phone_number', count: 1 }]);
  });

  it('normalises delivery statuses including failure details', () => {
    const parsed = parseWebhook(
      webhookBody({
        statuses: [
          statusEvent('wamid.1', 'delivered', from),
          statusEvent('wamid.2', 'failed', from, {
            errors: [{ code: 131047, title: 'Re-engagement message' }],
          }),
          statusEvent('wamid.3', 'weird', from),
        ],
      }),
    )!;
    expect(parsed.statuses).toHaveLength(2);
    expect(parsed.statuses[0]).toMatchObject({ waMessageId: 'wamid.1', status: 'DELIVERED' });
    expect(parsed.statuses[1]).toMatchObject({
      status: 'FAILED',
      errorCode: '131047',
      errorMessage: 'Re-engagement message',
    });
    expect(parsed.skipped).toEqual([{ reason: 'invalid_status', count: 1 }]);
  });

  it('skips non-messages fields (e.g. account updates)', () => {
    const body = {
      object: 'whatsapp_business_account',
      entry: [{ changes: [{ field: 'account_update', value: {} }] }],
    };
    expect(parseWebhook(body)!.skipped).toEqual([{ reason: 'unsupported_field', count: 1 }]);
  });
});
