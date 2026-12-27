/**
 * Go-live preflight. Read-only: never sends a WhatsApp message.
 *
 *   npm run preflight
 *   npm run preflight -- --public-url https://api.example.com   # also tests the webhook handshake
 *   npm run preflight -- --ai-call                              # one tiny OpenAI interpretation (≈ a fraction of a cent)
 *
 * Exit code 1 if any required check fails.
 */
import 'dotenv/config';
import { readdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Redis } from 'ioredis';
import { createDatabaseClient } from '../src/config/database.js';
import { parseEnvironment, EnvironmentValidationError, type Environment } from '../src/config/environment.js';
import { OpenAiProvider } from '../src/modules/ai/openai.provider.js';
import { TEMPLATE_DEFINITIONS } from '../src/modules/notifications/templates.js';
import { buildReportPayload } from '../src/modules/reports/report-payload.js';
import { ReportingClient } from '../src/modules/reports/reporting.client.js';
import { SYSTEM_EXPENSE_CATEGORIES, SYSTEM_INCOME_CATEGORIES } from '../src/shared/constants/categories.js';
import { localDate } from '../src/shared/utils/dates.js';
import { createLogger } from '../src/shared/utils/logger.js';

const { values } = parseArgs({
  options: { 'public-url': { type: 'string' }, 'ai-call': { type: 'boolean', default: false } },
});

type Status = 'ok' | 'fail' | 'warn' | 'skip';
const results: { name: string; status: Status; detail: string }[] = [];
const record = (name: string, status: Status, detail = '') => {
  results.push({ name, status, detail });
  const icon = { ok: '✅', fail: '❌', warn: '⚠️ ', skip: '⏭️ ' }[status];
  process.stdout.write(`${icon} ${name}${detail ? ` - ${detail}` : ''}\n`);
};
async function check(
  name: string,
  fn: () => Promise<{ status?: Status; detail?: string } | string | void>,
): Promise<void> {
  try {
    const r = await fn();
    if (typeof r === 'string') record(name, 'ok', r);
    else record(name, r?.status ?? 'ok', r?.detail ?? '');
  } catch (e) {
    record(name, 'fail', e instanceof Error ? e.message : String(e));
  }
}

async function graph(
  env: Environment,
  path: string,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(
    `${env.WHATSAPP_GRAPH_BASE_URL.replace(/\/+$/, '')}/${env.WHATSAPP_API_VERSION}${path}`,
    {
      headers: { authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}` },
      signal: AbortSignal.timeout(15_000),
    },
  );
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}
const metaError = (j: Record<string, unknown>) => {
  const e = j.error as { message?: string; code?: number } | undefined;
  return e ? `${e.code ?? ''} ${e.message ?? ''}`.trim() : 'unknown error';
};

async function main(): Promise<void> {
  let env: Environment;
  try {
    env = parseEnvironment(process.env);
    record(
      'configuration',
      'ok',
      `NODE_ENV=${env.NODE_ENV}, WhatsApp=${env.WHATSAPP_PROVIDER}, AI=${env.AI_PROVIDER}`,
    );
  } catch (e) {
    record(
      'configuration',
      'fail',
      e instanceof EnvironmentValidationError ? e.issues.join('; ') : String(e),
    );
    return finish();
  }
  if (env.NODE_ENV !== 'production')
    record('production mode', 'warn', 'NODE_ENV is not production (mock providers allowed)');

  // ---- Infrastructure
  const db = createDatabaseClient({ url: env.DATABASE_URL, poolMax: 2 });
  await check('database connection', async () => {
    await db.$queryRaw`SELECT 1`;
    return 'reachable';
  });
  await check('migrations applied', async () => {
    const expected = readdirSync('prisma/migrations', { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    const rows = await db.$queryRaw<
      { migration_name: string; finished_at: Date | null }[]
    >`SELECT migration_name, finished_at FROM _prisma_migrations`;
    const done = new Set(rows.filter((r) => r.finished_at).map((r) => r.migration_name));
    const missing = expected.filter((m) => !done.has(m));
    if (missing.length) throw new Error(`pending: ${missing.join(', ')} (run prisma migrate deploy)`);
    return `${expected.length}/${expected.length}`;
  });
  await check('system categories seeded', async () => {
    const n = await db.category.count({ where: { userId: null } });
    const want = SYSTEM_EXPENSE_CATEGORIES.length + SYSTEM_INCOME_CATEGORIES.length;
    if (n < want) throw new Error(`${n}/${want} (run npm run db:seed)`);
    return `${n} categories`;
  });
  await check('redis', async () => {
    const r = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true, connectTimeout: 3000 });
    try {
      await r.connect();
      const policy = await r.config('GET', 'maxmemory-policy').catch(() => null);
      const p = Array.isArray(policy) ? String(policy[1]) : 'unknown';
      if (p !== 'noeviction' && p !== 'unknown')
        return { status: 'warn' as Status, detail: `maxmemory-policy=${p}; BullMQ needs noeviction` };
      return `reachable (maxmemory-policy=${p})`;
    } finally {
      r.disconnect();
    }
  });
  await check('reporting service renders a verified workbook', async () => {
    const client = new ReportingClient(env.REPORTING_SERVICE_URL, env.REPORTING_SERVICE_API_KEY, 30_000);
    if (!client.configured) throw new Error('REPORTING_SERVICE_URL / REPORTING_SERVICE_API_KEY not set');
    const today = localDate(env.APP_TIMEZONE);
    const { payload } = buildReportPayload({
      reportId: 'preflight',
      type: 'DAILY',
      scope: 'FULL',
      format: 'XLSX',
      start: today,
      end: today,
      today,
      timezone: env.APP_TIMEZONE,
      currency: env.DEFAULT_CURRENCY,
      userDisplayName: null,
      scopeCategory: null,
      rows: [],
      ownedIds: new Set(),
      previous: null,
      budgetsByMonth: [],
      recurring: [],
      balances: { opening: null, closing: null, note: 'preflight' },
      generatedAt: new Date(),
    });
    const out = await client.render(payload, 'XLSX');
    return `${out.data.length} bytes, ${out.checks.length} checks passed (${out.generatorVersion})`;
  });

  // ---- WhatsApp
  if (env.WHATSAPP_PROVIDER !== 'meta') {
    record('WhatsApp Cloud API', 'skip', 'WHATSAPP_PROVIDER=mock');
  } else {
    await check('WhatsApp token + phone number', async () => {
      const r = await graph(
        env,
        `/${env.WHATSAPP_PHONE_NUMBER_ID}?fields=display_phone_number,verified_name,quality_rating,code_verification_status`,
      );
      if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${metaError(r.json)}`);
      const j = r.json as { display_phone_number?: string; verified_name?: string; quality_rating?: string };
      return `${j.verified_name ?? '?'} (${j.display_phone_number ?? '?'}), quality ${j.quality_rating ?? 'n/a'}`;
    });
    if (!env.WHATSAPP_BUSINESS_ACCOUNT_ID) {
      record(
        'webhook subscription & templates',
        'warn',
        'WHATSAPP_BUSINESS_ACCOUNT_ID not set - cannot check',
      );
    } else {
      await check('THIS app subscribed to WABA webhooks', async () => {
        // Which app owns our token? (Meta's sample "WA DevX" app is often the only
        // subscriber on new test accounts - then our webhook never receives messages.)
        const dbg = await graph(
          env,
          `/debug_token?input_token=${encodeURIComponent(env.WHATSAPP_ACCESS_TOKEN ?? '')}`,
        );
        const appId = (dbg.json.data as { app_id?: string } | undefined)?.app_id;
        const r = await graph(env, `/${env.WHATSAPP_BUSINESS_ACCOUNT_ID}/subscribed_apps`);
        if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${metaError(r.json)}`);
        const apps = (
          (r.json.data as { whatsapp_business_api_data?: { id?: string; name?: string } }[]) ?? []
        ).map((a) => a.whatsapp_business_api_data ?? {});
        if (!appId || !apps.some((a) => a.id === appId)) {
          throw new Error(
            `your app (${appId ?? 'unknown'}) is not subscribed; subscribed: ${apps.map((a) => a.name).join(', ') || 'none'} - fix: POST /${env.WHATSAPP_BUSINESS_ACCOUNT_ID}/subscribed_apps with your token`,
          );
        }
        return `${apps.find((a) => a.id === appId)?.name ?? appId} (${apps.length} app(s) total)`;
      });
      await check('message templates approved', async () => {
        const r = await graph(
          env,
          `/${env.WHATSAPP_BUSINESS_ACCOUNT_ID}/message_templates?fields=name,status,language&limit=200`,
        );
        if (r.status !== 200) throw new Error(`HTTP ${r.status}: ${metaError(r.json)}`);
        const status = new Map(
          ((r.json.data as { name: string; status: string; language: string }[]) ?? []).map((t) => [
            `${t.name}:${t.language}`,
            t.status,
          ]),
        );
        const report = Object.values(TEMPLATE_DEFINITIONS).map(
          (d) => `${d.name}=${status.get(`${d.name}:${d.language}`) ?? 'MISSING'}`,
        );
        const notApproved = report.filter((x) => !x.endsWith('=APPROVED'));
        return notApproved.length
          ? {
              status: 'warn',
              detail: `${notApproved.join(', ')} - proactive messages outside 24h will be skipped (npm run whatsapp:templates -- --create)`,
            }
          : `all ${report.length} approved`;
      });
    }
  }

  const publicUrl = values['public-url']?.replace(/\/+$/, '');
  if (publicUrl) {
    await check('public health endpoint (HTTPS)', async () => {
      if (!publicUrl.startsWith('https://')) throw new Error('Meta requires an https:// callback URL');
      const res = await fetch(`${publicUrl}/health`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.text()).slice(0, 60);
    });
    await check('public webhook verification handshake', async () => {
      if (!env.WHATSAPP_VERIFY_TOKEN) throw new Error('WHATSAPP_VERIFY_TOKEN not set');
      const challenge = String(Math.floor(Math.random() * 1e9));
      const res = await fetch(
        `${publicUrl}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(env.WHATSAPP_VERIFY_TOKEN)}&hub.challenge=${challenge}`,
        { signal: AbortSignal.timeout(10_000) },
      );
      const body = await res.text();
      if (res.status !== 200 || body !== challenge)
        throw new Error(`HTTP ${res.status}, challenge ${body === challenge ? 'echoed' : 'not echoed'}`);
      return 'challenge echoed - Meta "Verify and save" will succeed';
    });
  } else record('public webhook URL', 'skip', 'pass --public-url https://… to test');

  // ---- OpenAI
  if (env.AI_PROVIDER !== 'openai') {
    record(
      'OpenAI',
      'skip',
      `AI_PROVIDER=${env.AI_PROVIDER} - built-in rules engine, no external AI (${
        env.REPORTING_SERVICE_URL ? 'receipts via local OCR' : 'receipts off'
      }; voice notes off)`,
    );
  } else {
    const base = env.OPENAI_BASE_URL.replace(/\/+$/, '');
    for (const [label, model] of [
      ['chat model', env.OPENAI_MODEL],
      ['transcription model', env.OPENAI_TRANSCRIPTION_MODEL],
    ] as const) {
      if (!model) {
        record(`OpenAI ${label}`, label === 'chat model' ? 'fail' : 'warn', 'not configured');
        continue;
      }
      await check(`OpenAI ${label} (${model})`, async () => {
        const res = await fetch(`${base}/models/${encodeURIComponent(model)}`, {
          headers: { authorization: `Bearer ${env.OPENAI_API_KEY}` },
          signal: AbortSignal.timeout(15_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} - check the key and model name`);
        return 'available';
      });
    }
    if (values['ai-call']) {
      await check('OpenAI structured interpretation', async () => {
        const ai = new OpenAiProvider(
          {
            apiKey: env.OPENAI_API_KEY!,
            model: env.OPENAI_MODEL!,
            transcriptionModel: undefined,
            baseUrl: base,
            timeoutMs: 30_000,
          },
          createLogger({ level: 'silent' }),
        );
        const r = await ai.interpret({
          text: 'spent 200 on lunch',
          source: 'TEXT',
          today: localDate(env.APP_TIMEZONE),
          localTime: '13:00',
          timezone: env.APP_TIMEZONE,
          currency: env.DEFAULT_CURRENCY,
          categories: { expense: [...SYSTEM_EXPENSE_CATEGORIES], income: [...SYSTEM_INCOME_CATEGORIES] },
          accounts: [],
          pending: null,
          recent: [],
        });
        const t = r.transactions[0];
        if (r.intent !== 'CREATE_TRANSACTION' || (t?.amount !== '200' && t?.amount !== '200.00'))
          throw new Error(`unexpected interpretation: ${r.intent} ${t?.amount}`);
        return `intent ${r.intent}, ₹${t.amount}, ${t.category}`;
      });
    }
  }

  await db.$disconnect();
  finish();
}

function finish(): void {
  const failed = results.filter((r) => r.status === 'fail').length;
  const warned = results.filter((r) => r.status === 'warn').length;
  process.stdout.write(
    `\n${failed ? '❌' : '✅'} ${results.length} checks: ${failed} failed, ${warned} warning(s)\n`,
  );
  process.exit(failed ? 1 : 0);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
