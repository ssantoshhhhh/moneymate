import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { UserRecord } from '../../src/modules/users/user.service.js';
import { createHarness, type Harness } from '../helpers/conversation-harness.js';
import { hasDbAndRedis } from '../helpers/integration-env.js';

let seq = 0;
/** A payment screenshot as the mock AI provider reads it (unique bytes so the image dedupe never triggers). */
function screenshot(overrides: Record<string, unknown> = {}): Buffer {
  seq += 1;
  return Buffer.from(
    `RECEIPT:${JSON.stringify({
      is_receipt: true,
      merchant: 'RAMESH KIRANA',
      total_amount: '120.00',
      currency: 'INR',
      date: null,
      tax_amount: null,
      payment_method: 'UPI',
      category: null,
      items: [],
      confidence: 0.95,
      type: 'EXPENSE',
      kind: 'upi_screenshot',
      reference: `41234567${String(1000 + seq)}`,
      ...overrides,
    })}`,
  );
}

/** "ice cream" as a caption on a payment screenshot, or as a reply to the scan, labels that payment. */
describe.skipIf(!hasDbAndRedis)('labelling scanned payments', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  const send = (u: UserRecord, image: Buffer, caption?: string) =>
    h.sendMedia(u, 'IMAGE', image, 'image/jpeg', caption);
  const recorded = (u: UserRecord) =>
    h.c.db.transaction.findMany({
      where: { userId: u.id, deletedAt: null },
      include: { category: { select: { name: true } } },
    });

  it('uses the caption as the description and category', async () => {
    const u = await h.newUser();
    const [scan] = await send(u, screenshot(), 'ice cream');
    expect(scan).toContain('Paid to: RAMESH KIRANA');
    expect(scan).toContain('For: Ice Cream');
    expect(scan).toContain('Amount: ₹120');
    expect(scan).toContain('Category: Food');
    expect(scan).not.toContain('Tip:');
    await h.tap(u, h.buttonIds()[0]!);
    const [tx] = await recorded(u);
    expect(tx).toMatchObject({ description: 'Ice Cream', merchant: 'RAMESH KIRANA', source: 'RECEIPT' });
    expect(tx!.amount.toString()).toBe('120');
    expect(tx!.category?.name).toBe('Food');
  });

  it('a caption naming a category picks that category', async () => {
    const u = await h.newUser();
    const [scan] = await send(u, screenshot(), 'groceries');
    expect(scan).toContain('Category: Groceries');
  });

  it('keeps the screenshot amount when the caption disagrees, and says so', async () => {
    const u = await h.newUser();
    const [scan] = await send(u, screenshot(), 'ice cream 150');
    expect(scan).toContain('Amount: ₹120');
    expect(scan).toContain('Your caption says ₹150 but the payment shows ₹120 - I used the payment.');
  });

  it('uses the caption amount when the screenshot amount is unreadable', async () => {
    const u = await h.newUser();
    const [scan] = await send(u, screenshot({ total_amount: null }), 'ice cream 150');
    expect(scan).toContain('Amount: ₹150');
    expect(scan).toContain("I couldn't read the amount on the payment, so I used ₹150 from your caption.");
  });

  it('records a photo that is not a bill straight from its caption', async () => {
    const u = await h.newUser();
    const [reply] = await send(u, screenshot({ is_receipt: false }), 'ice cream 80');
    expect(reply).toMatch(/Expense recorded/);
    const [tx] = await recorded(u);
    expect(tx!.amount.toString()).toBe('80');
    expect(tx!.category?.name).toBe('Food');
  });

  it('a reply to the scan labels the pending payment', async () => {
    const u = await h.newUser();
    const [scan] = await send(u, screenshot());
    expect(scan).toContain('Tip: reply with what it was for (e.g. "ice cream") to label it.');
    const [relabelled] = await h.say(u, 'ice cream');
    expect(relabelled).toMatch(/^🏷️ \*Got it - Ice Cream\*/);
    expect(relabelled).toContain('Paid to: RAMESH KIRANA');
    expect(relabelled).toContain('Category: Food');
    expect(relabelled).toContain('Record this expense?');
    await h.tap(u, h.buttonIds()[0]!);
    const [tx] = await recorded(u);
    expect(tx).toMatchObject({ description: 'Ice Cream' });
    expect(tx!.category?.name).toBe('Food');
  });

  it('other messages during a pending scan are handled normally', async () => {
    const u = await h.newUser();
    await send(u, screenshot());
    expect((await h.say(u, "what's my balance"))[0]).not.toMatch(/Got it/);
    await send(u, screenshot());
    expect((await h.say(u, 'lunch 200'))[0]).toMatch(/Expense recorded/);
    const rows = await recorded(u);
    expect(rows.map((t) => t.amount.toString())).toEqual(['200']); // the scan was not recorded
  });
});
