/**
 * Manage MoneyMate's WhatsApp message templates (definitions live in
 * src/modules/notifications/templates.ts).
 *
 *   npm run whatsapp:templates                 # dry run: print the payloads
 *   npm run whatsapp:templates -- --status     # show approval status from Meta
 *   npm run whatsapp:templates -- --create     # submit missing templates for review
 *
 * Needs WHATSAPP_ACCESS_TOKEN and WHATSAPP_BUSINESS_ACCOUNT_ID for --status/--create.
 */
import 'dotenv/config';
import { parseArgs } from 'node:util';
import { TEMPLATE_DEFINITIONS, toMetaTemplateCreate } from '../src/modules/notifications/templates.js';

const { values } = parseArgs({
  options: { create: { type: 'boolean', default: false }, status: { type: 'boolean', default: false } },
});
const defs = Object.values(TEMPLATE_DEFINITIONS);
const base = `${(process.env.WHATSAPP_GRAPH_BASE_URL ?? 'https://graph.facebook.com').replace(/\/+$/, '')}/${process.env.WHATSAPP_API_VERSION ?? 'v23.0'}`;
const token = process.env.WHATSAPP_ACCESS_TOKEN;
const waba = process.env.WHATSAPP_BUSINESS_ACCOUNT_ID;

async function graph(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
  });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

async function main(): Promise<void> {
  if (!values.create && !values.status) {
    for (const d of defs) process.stdout.write(`${JSON.stringify(toMetaTemplateCreate(d), null, 2)}\n`);
    process.stdout.write(`\n${defs.length} template(s). Use --status or --create with real credentials.\n`);
    return;
  }
  if (!token || !waba) throw new Error('WHATSAPP_ACCESS_TOKEN and WHATSAPP_BUSINESS_ACCOUNT_ID are required');
  const list = await graph(
    'GET',
    `/${waba}/message_templates?fields=name,status,language,category&limit=200`,
  );
  if (list.status !== 200)
    throw new Error(`Meta returned HTTP ${list.status}: ${JSON.stringify(list.json.error ?? {})}`);
  const existing = new Map(
    ((list.json.data as { name: string; status: string; language: string }[]) ?? []).map((t) => [
      `${t.name}:${t.language}`,
      t.status,
    ]),
  );

  for (const d of defs) {
    const key = `${d.name}:${d.language}`;
    const status = existing.get(key);
    if (status) {
      process.stdout.write(`${d.name.padEnd(22)} ${status}\n`);
      continue;
    }
    if (!values.create) {
      process.stdout.write(`${d.name.padEnd(22)} MISSING\n`);
      continue;
    }
    const res = await graph('POST', `/${waba}/message_templates`, toMetaTemplateCreate(d));
    process.stdout.write(
      `${d.name.padEnd(22)} ${res.status === 200 ? `submitted (${String(res.json.status ?? 'PENDING')})` : `FAILED HTTP ${res.status}: ${JSON.stringify(res.json.error ?? {})}`}\n`,
    );
  }
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
