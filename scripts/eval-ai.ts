/**
 * Evaluates the interpretation layer against tests/eval/interpretation-cases.json.
 *
 *   npm run eval:ai                       # rule-based interpreter (baseline, no network)
 *   AI_PROVIDER=openai npm run eval:ai    # the configured OpenAI model (uses API credits)
 *   npm run eval:ai -- --min-intent 0.95 --out eval-report.json
 *
 * Scores what the *backend* would do with the model output: amounts must be
 * present in the user's words (provenance), periods are resolved the same way
 * the handlers resolve them. Exit code 1 if below the thresholds.
 */
import 'dotenv/config';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import type { AiInterpretation } from '../src/modules/ai/ai.contract.js';
import type { AiProvider, InterpretInput } from '../src/modules/ai/ai.provider.js';
import { MockAiProvider } from '../src/modules/ai/mock.provider.js';
import { OpenAiProvider } from '../src/modules/ai/openai.provider.js';
import { SYSTEM_EXPENSE_CATEGORIES, SYSTEM_INCOME_CATEGORIES } from '../src/shared/constants/categories.js';
import { isAmountInText } from '../src/shared/utils/amounts.js';
import { findDateInText, parsePeriod } from '../src/shared/utils/date-phrases.js';
import { addDays } from '../src/shared/utils/dates.js';
import { createLogger } from '../src/shared/utils/logger.js';
import { money } from '../src/shared/utils/money.js';

interface ExpectedTx {
  amount: string;
  type: string;
  category?: string;
  dayOffset?: number;
}
interface Case {
  text: string;
  intent: string;
  tx?: ExpectedTx[];
  clarify?: boolean;
  confirm?: boolean;
  noTx?: boolean;
  period?: [string | number, string | number];
  format?: 'XLSX' | 'PDF';
  budget?: { category: string | null; amount: string };
  goal?: { name: string; amount: string };
}

const { values } = parseArgs({
  options: {
    file: { type: 'string', default: 'tests/eval/interpretation-cases.json' },
    'min-intent': { type: 'string', default: '0' },
    'min-fields': { type: 'string', default: '0' },
    out: { type: 'string' },
    concurrency: { type: 'string', default: '4' },
  },
});
const data = JSON.parse(readFileSync(values.file!, 'utf8')) as {
  today: string;
  timezone: string;
  currency: string;
  cases: Case[];
};

function provider(): AiProvider {
  if (process.env.AI_PROVIDER === 'openai') {
    if (!process.env.OPENAI_API_KEY || !process.env.OPENAI_MODEL)
      throw new Error('OPENAI_API_KEY and OPENAI_MODEL are required');
    return new OpenAiProvider(
      {
        apiKey: process.env.OPENAI_API_KEY,
        model: process.env.OPENAI_MODEL,
        transcriptionModel: undefined,
        baseUrl: (process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/+$/, ''),
        timeoutMs: 30_000,
      },
      createLogger({ level: 'warn' }),
    );
  }
  return new MockAiProvider();
}

const resolveDay = (v: string | number) => (typeof v === 'number' ? addDays(data.today, v) : v);

function score(c: Case, ai: AiInterpretation): { checks: Record<string, boolean>; notes: string[] } {
  const checks: Record<string, boolean> = { intent: ai.intent === c.intent };
  const notes: string[] = [];
  const amounts = ai.transactions.map((t) => t.amount);
  const unsupported = amounts.filter((a) => a && !isAmountInText(a, c.text));
  if (unsupported.length)
    notes.push(`amount(s) not in text: ${unsupported.join(', ')} (guards would ask instead)`);
  checks.provenance = unsupported.length === 0;

  if (c.tx) {
    checks.count = ai.transactions.length === c.tx.length;
    c.tx.forEach((e, i) => {
      const t = ai.transactions[i];
      checks[`tx${i}.amount`] = Boolean(
        t?.amount && money(t.amount).eq(e.amount) && isAmountInText(t.amount, c.text),
      );
      checks[`tx${i}.type`] = t?.type === e.type;
      if (e.category)
        checks[`tx${i}.category`] = (t?.category ?? '').toLowerCase() === e.category.toLowerCase();
      if (e.dayOffset !== undefined) {
        // Backend re-resolves the quoted phrase deterministically; the model's date is the fallback.
        const date = (t?.date_text && findDateInText(t.date_text, data.today)?.date) ?? t?.date ?? data.today;
        checks[`tx${i}.date`] = date === addDays(data.today, e.dayOffset);
      }
    });
  }
  if (c.clarify)
    checks.clarify =
      ai.transactions.length === 0 ||
      ai.transactions.some((t) => !t.amount || !t.type || !isAmountInText(t.amount, c.text));
  if (c.confirm)
    checks.confirm =
      ai.requires_confirmation ||
      ai.transactions.some((t) => t.counterparty_is_person) ||
      ai.confidence < 0.7;
  if (c.noTx) checks.noTransactions = ai.transactions.filter((t) => t.amount).length === 0;
  if (c.period) {
    const p = parsePeriod(ai.period.text ?? c.text, data.today);
    const [s, e] = p.ok ? [p.period.start, p.period.end] : [ai.period.start_date, ai.period.end_date];
    checks.period = s === resolveDay(c.period[0]) && e === resolveDay(c.period[1]);
  }
  if (c.format) checks.format = (ai.report.format ?? 'XLSX') === c.format;
  if (c.budget) {
    checks['budget.amount'] = Boolean(ai.budget.amount && money(ai.budget.amount).eq(c.budget.amount));
    checks['budget.category'] =
      (ai.budget.category ?? null)?.toLowerCase() === c.budget.category?.toLowerCase();
  }
  if (c.goal) {
    checks['goal.amount'] = Boolean(ai.goal.target_amount && money(ai.goal.target_amount).eq(c.goal.amount));
    checks['goal.name'] = (ai.goal.name ?? '').toLowerCase().includes(c.goal.name);
  }
  return { checks, notes };
}

async function main(): Promise<void> {
  const ai = provider();
  const input = (text: string): InterpretInput => ({
    text,
    source: 'TEXT',
    today: data.today,
    localTime: '20:00',
    timezone: data.timezone,
    currency: data.currency,
    categories: { expense: [...SYSTEM_EXPENSE_CATEGORIES], income: [...SYSTEM_INCOME_CATEGORIES] },
    accounts: ['HDFC', 'Savings'],
    pending: null,
    recent: [],
  });
  const results: {
    text: string;
    checks: Record<string, boolean>;
    notes: string[];
    error?: string;
    ms: number;
  }[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Number(values.concurrency) }, async () => {
      while (next < data.cases.length) {
        const c = data.cases[next++]!;
        const t0 = performance.now();
        try {
          const out = await ai.interpret(input(c.text));
          results.push({ text: c.text, ...score(c, out), ms: performance.now() - t0 });
        } catch (e) {
          results.push({
            text: c.text,
            checks: { intent: false },
            notes: [],
            error: e instanceof Error ? e.message : String(e),
            ms: performance.now() - t0,
          });
        }
      }
    }),
  );

  const intentAcc = results.filter((r) => r.checks.intent).length / results.length;
  const allChecks = results.flatMap((r) => Object.values(r.checks));
  const fieldAcc = allChecks.filter(Boolean).length / allChecks.length;
  const perfect = results.filter((r) => Object.values(r.checks).every(Boolean)).length;
  const provenanceViolations = results.filter((r) => r.checks.provenance === false).length;
  const lat = results.map((r) => r.ms).sort((a, b) => a - b);

  process.stdout.write(`Provider: ${ai.name}  cases: ${results.length}\n`);
  process.stdout.write(
    `Intent accuracy: ${(intentAcc * 100).toFixed(1)}%   Field accuracy: ${(fieldAcc * 100).toFixed(1)}%   Fully correct: ${perfect}/${results.length}\n`,
  );
  process.stdout.write(
    `Hallucinated amounts (blocked by guards): ${provenanceViolations}   Latency p50 ${lat[Math.floor(lat.length / 2)]!.toFixed(0)} ms, p95 ${lat[Math.floor(lat.length * 0.95)]!.toFixed(0)} ms\n\nFailures:\n`,
  );
  for (const r of results.filter((x) => !Object.values(x.checks).every(Boolean))) {
    const failed = Object.entries(r.checks)
      .filter(([, v]) => !v)
      .map(([k]) => k);
    process.stdout.write(
      `  ✗ "${r.text}" -> ${r.error ?? failed.join(', ')}${r.notes.length ? ` (${r.notes.join('; ')})` : ''}\n`,
    );
  }
  if (values.out)
    writeFileSync(values.out, JSON.stringify({ provider: ai.name, intentAcc, fieldAcc, results }, null, 2));
  if (intentAcc < Number(values['min-intent']) || fieldAcc < Number(values['min-fields'])) process.exit(1);
}

main().catch((e: unknown) => {
  process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
