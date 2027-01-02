import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdminApp } from '../../src/modules/admin/admin.app.js';
import { HealthService } from '../../src/modules/health/health.service.js';
import type { UserRecord } from '../../src/modules/users/user.service.js';
import { createHarness, type Harness } from '../helpers/conversation-harness.js';
import { hasDbAndRedis } from '../helpers/integration-env.js';
import { silentLogger } from '../helpers/test-logger.js';

const PASSWORD = 'integration-admin-pass';

/**
 * The portal is scoped to one selected account: every page shows that
 * account's data only. It escapes user input and never writes.
 */
describe.skipIf(!hasDbAndRedis)('admin portal', () => {
  let h: Harness;
  let app: Express;
  let session: string;
  let alice: UserRecord;
  let bob: UserRecord;

  beforeAll(async () => {
    h = await createHarness();
    app = createAdminApp({
      db: h.c.db,
      logger: silentLogger,
      health: new HealthService(h.c.healthChecks, '0.0.0'),
      queues: h.c.queues,
      password: PASSWORD,
      sessionHours: 1,
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      version: '0.0.0',
      envName: 'test',
      config: [['AI_PROVIDER', 'mock']],
    });
    const login = await request(app).post('/login').type('form').send({ password: PASSWORD });
    session = String(login.headers['set-cookie']).split(';')[0]!;

    alice = await h.newUser({ name: '<img src=x onerror=alert(1)> Alice' });
    await h.say(alice, 'Spent 240 on biryani');
    await h.say(alice, 'Received 15000 as salary');
    await h.say(alice, 'Set budget 5000 for food');

    bob = await h.newUser({ name: 'Bob Portal' });
    await h.say(bob, 'Spent 7777 on petrol');
  });
  afterAll(async () => {
    await h?.close();
  });

  /** Picks an account and returns the cookies of that browser session. */
  async function selectAccount(id: string): Promise<string> {
    const res = await request(app).get(`/select/${id}`).set('Cookie', session);
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/');
    const account = String(res.headers['set-cookie']).split(';')[0]!;
    expect(account).toBe(`mm_account=${id}`);
    return `${session}; ${account}`;
  }
  const get = (path: string, cookies: string) => request(app).get(path).set('Cookie', cookies);

  it('asks for an account before showing any data', async () => {
    for (const path of ['/', '/transactions', '/messages', '/budgets', '/audit']) {
      const res = await get(path, session);
      expect(res.status, path).toBe(303);
      expect(res.headers.location, path).toBe('/select');
    }
    const picker = await get('/select', session);
    expect(picker.status).toBe(200);
    expect(picker.text).toContain('Select an account');
    expect(picker.text).toContain(`href="/select/${alice.id}"`);
    expect(picker.text).toContain(`href="/select/${bob.id}"`);
    expect(picker.text).toContain('All accounts combined');
    expect(picker.text).not.toContain('<img src=x');

    const search = await get('/select?q=Bob%20Portal', session);
    expect(search.text).toContain(`href="/select/${bob.id}"`);
    expect(search.text).not.toContain(`href="/select/${alice.id}"`);
  });

  it('shows only the selected account everywhere', async () => {
    const asAlice = await selectAccount(alice.id);

    const dash = await get('/', asAlice);
    expect(dash.status).toBe(200);
    expect(dash.text).toContain('₹15,000');
    expect(dash.text).toContain('Income vs expenses');
    expect(dash.text).not.toContain('7,777');

    const tx = await get('/transactions', asAlice);
    expect(tx.text).toContain('₹240');
    expect(tx.text).not.toContain('₹7,777');
    expect(tx.text).not.toContain('name="user"'); // no user filter inside one account

    // The URL cannot widen the scope to another account.
    const sneaky = await get(`/transactions?user=${bob.id}`, asAlice);
    expect(sneaky.text).not.toContain('₹7,777');
    expect(sneaky.text).toContain('₹240');

    const profile = await get('/profile', asAlice);
    expect(profile.status).toBe(200);
    expect(profile.text).toContain('₹5,000');
    expect(profile.text).toContain('Active budgets');
    expect((await get('/users', asAlice)).headers.location).toBe('/profile');

    const csv = await get('/transactions.csv', asAlice);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('240.00');
    expect(csv.text).not.toContain('7777.00');
  });

  it("hides another account's transaction detail", async () => {
    const asBob = await selectAccount(bob.id);
    const bobList = await get('/transactions', asBob);
    const bobTx = /href="\/transactions\/([0-9a-f-]{36})"/.exec(bobList.text)?.[1];
    expect(bobTx).toBeDefined();
    expect((await get(`/transactions/${bobTx}`, asBob)).status).toBe(200);

    const asAlice = await selectAccount(alice.id);
    expect((await get(`/transactions/${bobTx}`, asAlice)).status).toBe(404);
  });

  it('renders every section for one account and escapes its name', async () => {
    const asAlice = await selectAccount(alice.id);
    for (const path of [
      '/',
      '/profile',
      '/transactions?type=EXPENSE',
      '/messages?direction=INBOUND',
      '/accounts',
      '/categories',
      '/budgets',
      '/recurring',
      '/goals',
      '/reports',
      '/notifications',
      '/conversations',
      '/audit',
      '/system',
    ]) {
      const res = await get(path, asAlice);
      expect(res.status, path).toBe(200);
      expect(res.text, path).not.toContain('<img src=x');
      expect(res.text, path).toContain('&lt;img src=x onerror=alert(1)&gt; Alice'); // sidebar account box
    }
    const budgets = await get('/budgets', asAlice);
    expect(budgets.text).not.toContain('<th>User</th>');
  });

  it('offers a combined view of all accounts', async () => {
    const res = await request(app).get('/select/all').set('Cookie', session);
    const all = `${session}; ${String(res.headers['set-cookie']).split(';')[0]}`;
    const tx = await get('/transactions', all);
    expect(tx.text).toContain('<th>User</th>');
    expect(tx.text).toContain('All accounts');
    const users = await get('/users', all);
    expect(users.status).toBe(200);
    expect(users.text).toContain(`href="/select/${bob.id}"`);
  });

  it('ignores invalid filters and unknown accounts', async () => {
    const asAlice = await selectAccount(alice.id);
    expect((await get('/transactions?type=NOPE&from=2027-13-45&page=-3', asAlice)).status).toBe(200);
    const unknown = await get('/select/00000000-0000-0000-0000-000000000000', session);
    expect(unknown.headers.location).toBe('/select');
    const stale = await get('/', `${session}; mm_account=00000000-0000-0000-0000-000000000000`);
    expect(stale.headers.location).toBe('/select');
    expect((await get('/nowhere', asAlice)).status).toBe(404);
  });
});
