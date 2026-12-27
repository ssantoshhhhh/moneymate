import { randomInt, randomUUID } from 'node:crypto';
import { computeSignature } from '../../src/modules/whatsapp/signature.js';

export const TEST_PHONE_NUMBER_ID = '1234567890';
export const TEST_APP_SECRET = 'test-app-secret-0123456789';

export function randomWaId(): string {
  return `91${randomInt(6_000_000_000, 9_999_999_999)}`;
}

export function wamid(): string {
  return `wamid.TEST${randomUUID().replace(/-/g, '')}`;
}

type Msg = Record<string, unknown>;

export function textMessage(from: string, body: string, opts: { id?: string; ts?: number } = {}): Msg {
  return {
    from,
    id: opts.id ?? wamid(),
    timestamp: String(opts.ts ?? Math.floor(Date.now() / 1000)),
    type: 'text',
    text: { body },
  };
}

export function buttonReply(
  from: string,
  replyId: string,
  title: string,
  opts: { id?: string; ts?: number } = {},
): Msg {
  return {
    from,
    id: opts.id ?? wamid(),
    timestamp: String(opts.ts ?? Math.floor(Date.now() / 1000)),
    type: 'interactive',
    interactive: { type: 'button_reply', button_reply: { id: replyId, title } },
  };
}

export function statusEvent(id: string, status: string, recipient: string, extra: Msg = {}): Msg {
  return { id, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: recipient, ...extra };
}

export function webhookBody(
  opts: { messages?: Msg[]; statuses?: Msg[]; name?: string; phoneNumberId?: string } = {},
): Record<string, unknown> {
  const from = (opts.messages?.[0]?.from as string | undefined) ?? '919999999999';
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA_ID',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '15550000000',
                phone_number_id: opts.phoneNumberId ?? TEST_PHONE_NUMBER_ID,
              },
              ...(opts.messages && {
                contacts: [{ wa_id: from, profile: { name: opts.name ?? 'Asha Verma' } }],
                messages: opts.messages,
              }),
              ...(opts.statuses && { statuses: opts.statuses }),
            },
          },
        ],
      },
    ],
  };
}

export function signed(body: unknown, secret = TEST_APP_SECRET): { raw: string; signature: string } {
  const raw = JSON.stringify(body);
  return { raw, signature: computeSignature(Buffer.from(raw), secret) };
}
