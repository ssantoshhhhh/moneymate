import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReportingClient } from '../../src/modules/reports/reporting.client.js';
import { createHarness, type Harness } from '../helpers/conversation-harness.js';
import { hasDbAndRedis } from '../helpers/integration-env.js';

/**
 * Chat -> report request -> Node payload (reconciled) -> REAL Python renderer
 * (reconciles again, renders, re-validates) -> stored -> uploaded -> sent.
 *
 *   TEST_REPORTING_URL=http://localhost:8000 TEST_REPORTING_KEY=... npm run test:integration
 */
const url = process.env.TEST_REPORTING_URL;
const key = process.env.TEST_REPORTING_KEY ?? 'dev-only-reporting-key-change-me';
const outDir = process.env.REPORT_ARTIFACT_DIR;

describe.skipIf(!hasDbAndRedis || !url)('reports with the real Python renderer', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({}, { realReporting: new ReportingClient(url, key) });
  });
  afterAll(async () => {
    await h?.close();
  });

  async function generate(user: Awaited<ReturnType<Harness['newUser']>>, request: string) {
    h.wa.reset();
    expect((await h.say(user, request))[0]).toContain('Generating your report');
    const r = await h.c.db.generatedReport.findFirstOrThrow({
      where: { userId: user.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(await h.c.reports.generateAndDeliver(r.id)).toBe('sent');
    const upload = h.wa.uploads.at(-1)!;
    const row = await h.c.db.generatedReport.findUniqueOrThrow({ where: { id: r.id } });
    const caption = (
      await h.c.db.whatsAppMessage.findUniqueOrThrow({ where: { id: row.outboundMessageId! } })
    ).textContent!;
    if (outDir) writeFileSync(`${outDir}/${upload.filename}`, upload.data);
    return { row, upload, caption };
  }

  it('delivers a verified monthly Excel workbook whose caption matches the data', async () => {
    const u = await h.newUser({ name: 'Asha Verma' });
    for (const m of [
      'Received 35000 as salary on 01-12-2026',
      'paid 15000 for rent on 01-12-2026',
      'spent 1200 on groceries on 05-12-2026',
      'spent 250 on lunch on 06-12-2026 and 60 on tea',
      'spent 2300 on shoes on 10-12-2026',
      'Got a refund of 500 for my shoes order on 12-12-2026',
      'Set my shopping budget to 1500',
    ])
      await h.say(u, m);
    const { row, upload, caption } = await generate(u, 'Generate my December 2026 financial report in Excel');
    expect(upload.filename).toBe('December_2026_Financial_Report.xlsx');
    expect(upload.data.subarray(0, 2).toString()).toBe('PK');
    expect(row).toMatchObject({
      type: 'MONTHLY',
      format: 'XLSX',
      status: 'UPLOADED',
      generatorVersion: 'moneymate-reporting/1.0.0',
    });
    expect(caption).toContain('Your December 2026 report is ready!');
    expect(caption).toContain('Total Income: ₹35,000');
    expect(caption).toContain('Total Expenses: ₹18,310'); // 15000+1200+250+60+2300-500
    expect(caption).toContain('Net Cash Flow: ₹16,690');
    expect(caption).toContain('Total Transactions: 7');
    expect(caption).toContain('Excel workbook is attached');
  });

  it('delivers a PDF statement and a custom-range workbook', async () => {
    const u = await h.newUser();
    await h.say(u, 'spent 100 on tea on 01-11-2026');
    await h.say(u, 'spent 200 on tea on 15-12-2026');
    await h.say(u, 'spent 300 on tea on 16-12-2026');
    const pdf = await generate(u, 'Generate my monthly report for December 2026 in PDF');
    expect(pdf.upload.data.subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.upload.mimeType).toBe('application/pdf');
    const custom = await generate(u, 'Generate my financial report from 01-11-2026 to 15-12-2026');
    expect(custom.caption).toContain('Period: 01-11-2026 to 15-12-2026');
    expect(custom.caption).toContain('Total Expenses: ₹300');
    expect(custom.caption).toContain('Total Transactions: 2');
  });

  it('delivers an empty-period report honestly', async () => {
    const u = await h.newUser();
    const { caption, upload } = await generate(u, 'Generate my report for January 2026');
    expect(caption).toContain('No transactions were recorded in this period.');
    expect(upload.data.length).toBeGreaterThan(1000);
  });
});
