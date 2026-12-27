/**
 * Webhook load test: many users sending messages concurrently.
 * Measures webhook acknowledgement latency and end-to-end processing time.
 *
 *   npm run load-test -- --users 50 --messages 10 --concurrency 25
 *
 * Requires the stack running with WHATSAPP_PROVIDER=mock (never point this at a
 * real WhatsApp number). Uses dedicated wa_ids 91800000xxxx and removes them
 * from the database afterwards.
 */
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { createDatabaseClient } from '../src/config/database.js';
import { computeSignature } from '../src/modules/whatsapp/signature.js';

const { values } = parseArgs({
  options: {
    users: { type: 'string', default: '50' },
    messages: { type: 'string', default: '10' },
    concurrency: { type: 'string', default: '25' },
    url: { type: 'string', default: `http://localhost:${process.env.PORT ?? 47100}/webhooks/whatsapp` },
    timeout: { type: 'string', default: '180' },
  },
});
const USERS = Number(values.users);
const MESSAGES = Number(values.messages);
const CONCURRENCY = Number(values.concurrency);
const secret = process.env.WHATSAPP_APP_SECRET;
if (!secret) throw new Error('WHATSAPP_APP_SECRET required');
const db = createDatabaseClient({ url: process.env.DATABASE_URL!, poolMax: 2 });

const texts = [
  'spent 120 on tea',
  'spent 250 on lunch',
  'Received 500 as gift',
  'How much did I spend today?',
  '/today',
  'paid 60 for auto',
  'spent 1200 on groceries',
  '/balance',
];
const waIds = Array.from({ length: USERS }, (_, i) => `91800000${String(i).padStart(4, '0')}`);

function body(from: string, messages: { id: string; text?: string; button?: string; ts: number }[]): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'LOAD',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: {
                display_phone_number: '15550000000',
                phone_number_id: process.env.WHATSAPP_PHONE_NUMBER_ID ?? 'LOAD',
              },
              contacts: [{ wa_id: from, profile: { name: 'Load Test' } }],
              messages: messages.map((m) => ({
                from,
                id: m.id,
                timestamp: String(m.ts),
                ...(m.button
                  ? {
                      type: 'interactive',
                      interactive: { type: 'button_reply', button_reply: { id: m.button, title: 'ok' } },
                    }
                  : { type: 'text', text: { body: m.text } }),
              })),
            },
          },
        ],
      },
    ],
  });
}

async function post(raw: string): Promise<number> {
  const t = performance.now();
  const res = await fetch(values.url!, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': computeSignature(Buffer.from(raw), secret!),
    },
    body: raw,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  await res.arrayBuffer();
  return performance.now() - t;
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (i < items.length) await fn(items[i++]!);
    }),
  );
}

const pct = (xs: number[], p: number) =>
  xs.sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]!;

async function main() {
  await db.whatsAppMessage.deleteMany({ where: { peerWaId: { in: waIds } } });
  await db.user.deleteMany({ where: { waId: { in: waIds } } });

  // Onboard: first message + consent.
  const now = Math.floor(Date.now() / 1000);
  await pool(waIds, CONCURRENCY, async (w) => {
    await post(body(w, [{ id: `wamid.LOAD${randomUUID()}`, text: 'hi', ts: now }]));
  });
  await new Promise((r) => setTimeout(r, 1500));
  await pool(waIds, CONCURRENCY, async (w) => {
    await post(body(w, [{ id: `wamid.LOAD${randomUUID()}`, button: 'consent:accept', ts: now + 1 }]));
  });
  await new Promise((r) => setTimeout(r, 2000));

  const jobs = waIds.flatMap((w) => Array.from({ length: MESSAGES }, (_, k) => ({ w, k })));
  const latencies: number[] = [];
  const started = performance.now();
  await pool(jobs, CONCURRENCY, async ({ w, k }) => {
    latencies.push(
      await post(
        body(w, [{ id: `wamid.LOAD${randomUUID()}`, text: texts[k % texts.length]!, ts: now + 10 + k }]),
      ),
    );
  });
  const sentMs = performance.now() - started;
  const total = jobs.length;

  const deadline = Date.now() + Number(values.timeout) * 1000;
  let done = 0;
  while (Date.now() < deadline) {
    done = await db.whatsAppMessage.count({
      where: {
        peerWaId: { in: waIds },
        direction: 'INBOUND',
        status: { in: ['PROCESSED', 'IGNORED', 'FAILED'] },
      },
    });
    if (done >= total + 2 * USERS) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const e2eMs = performance.now() - started;
  const failed = await db.whatsAppMessage.count({
    where: { peerWaId: { in: waIds }, direction: 'INBOUND', status: 'FAILED' },
  });
  const txs = await db.transaction.count({ where: { user: { waId: { in: waIds } } } });
  const dupes = await db.$queryRaw<
    { n: bigint }[]
  >`SELECT COUNT(*)::bigint AS n FROM (SELECT source_message_id, source_index FROM transactions WHERE source_message_id IS NOT NULL GROUP BY 1,2 HAVING COUNT(*) > 1) d`;

  process.stdout.write(
    [
      `users=${USERS} messages/user=${MESSAGES} concurrency=${CONCURRENCY} total=${total}`,
      `webhook ack latency ms: p50=${pct(latencies, 0.5).toFixed(1)} p95=${pct(latencies, 0.95).toFixed(1)} p99=${pct(latencies, 0.99).toFixed(1)} max=${Math.max(...latencies).toFixed(1)}`,
      `ingest throughput: ${(total / (sentMs / 1000)).toFixed(0)} msg/s`,
      `end-to-end: ${done - 2 * USERS}/${total} processed in ${(e2eMs / 1000).toFixed(1)} s (${(total / (e2eMs / 1000)).toFixed(0)} msg/s), failed=${failed}`,
      `transactions created=${txs}, duplicate (message,index) pairs=${dupes[0]?.n ?? 0}`,
    ].join('\n') + '\n',
  );

  await db.whatsAppMessage.deleteMany({ where: { peerWaId: { in: waIds } } });
  await db.user.deleteMany({ where: { waId: { in: waIds } } });
  await db.$disconnect();
}

main().catch(async (e) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  await db.$disconnect();
  process.exit(1);
});
