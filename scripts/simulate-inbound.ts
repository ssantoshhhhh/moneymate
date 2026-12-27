/**
 * Local development helper: sends a correctly signed fake WhatsApp webhook to
 * the running API, exactly as Meta would. Works with WHATSAPP_PROVIDER=mock
 * (replies are appended to WHATSAPP_MOCK_OUTBOX_FILE).
 *
 *   npm run simulate -- --text "hi"
 *   npm run simulate -- --button consent:accept
 *   npm run simulate -- --from 919812345678 --name "Ravi" --text "/help"
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { computeSignature } from '../src/modules/whatsapp/signature.js';

const { values } = parseArgs({
  options: {
    from: { type: 'string', default: '919900000001' },
    name: { type: 'string', default: 'Dev User' },
    text: { type: 'string' },
    button: { type: 'string' },
    url: { type: 'string', default: `http://localhost:${process.env.PORT ?? 47100}/webhooks/whatsapp` },
  },
});

const secret = process.env.WHATSAPP_APP_SECRET;
if (!secret) {
  process.stderr.write('WHATSAPP_APP_SECRET must be set (see .env.example)\n');
  process.exit(1);
}
if (!values.text && !values.button) {
  process.stderr.write('Pass --text "<message>" or --button <reply-id>\n');
  process.exit(1);
}

const id = `wamid.SIM${randomUUID().replace(/-/g, '')}`;
const message = values.button
  ? {
      type: 'interactive',
      interactive: { type: 'button_reply', button_reply: { id: values.button, title: values.button } },
    }
  : { type: 'text', text: { body: values.text } };

const body = JSON.stringify({
  object: 'whatsapp_business_account',
  entry: [
    {
      id: 'SIMULATED_WABA',
      changes: [
        {
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: {
              display_phone_number: '15550000000',
              phone_number_id: process.env.WHATSAPP_PHONE_NUMBER_ID ?? 'SIMULATED',
            },
            contacts: [{ wa_id: values.from, profile: { name: values.name } }],
            messages: [
              { from: values.from, id, timestamp: String(Math.floor(Date.now() / 1000)), ...message },
            ],
          },
        },
      ],
    },
  ],
});

const res = await fetch(values.url, {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'x-hub-signature-256': computeSignature(Buffer.from(body), secret),
  },
  body,
});
process.stdout.write(`${res.status} ${await res.text()}  (message id ${id})\n`);
if (process.env.WHATSAPP_MOCK_OUTBOX_FILE) {
  process.stdout.write(`Replies are appended to ${process.env.WHATSAPP_MOCK_OUTBOX_FILE}\n`);
}
