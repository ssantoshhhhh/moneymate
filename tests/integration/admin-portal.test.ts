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

/** Every admin page renders real data, escapes user input and never needs a write. */
describe.skipIf(!hasDbAndRedis)('admin portal', () => {
  let h: Harness;
  let app: Express;
  let cookie: string;
  let user: UserRecord;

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
    cookie = String(login.headers['set-cookie']).split(';')[0]!;

    user = await h.newUser({ name: '<img src=x onerror=alert(1)> Admin' });
    await h.say(user, 'Spent 240 on biryani');
    await h.say(user, 'Received 15000 as salary');
    await h.say(user, 'Set budget 5000 for food');
  });
  afterAll(async () => {
    await h?.close();
  });

  const get = (path: string) => request(app).get(path).set('Cookie', cookie);

  it('renders the dashboard with this month and the latest activity', async () => {
    const res = await get('/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Income vs expenses');
    expect(res.text).toContain('Top expense categories');
    expect(res.text).toContain('Latest transactions');
    expect(res.text).toContain('<svg');
    // Other test files share the database in parallel, so the dashboard's
    // "latest 8" list is not guaranteed to include this user's rows.
    expect(res.text).toMatch(/href="\/transactions\/[0-9a-f-]{36}"/);
  });

  it('escapes user-controlled text everywhere', async () => {
    for (const path of ['/', '/users', `/users/${user.id}`, `/transactions?user=${user.id}`, '/messages']) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.text, path).not.toContain('<img src=x');
    }
    expect((await get('/users')).text).toContain('&lt;img src=x onerror=alert(1)&gt; Admin');
  });

  it('shows a user with totals, budgets and recent transactions', async () => {
    const res = await get(`/users/${user.id}`);
    expect(res.text).toContain('₹15,000');
    expect(res.text).toContain('₹5,000');
    expect(res.text).toContain('Active budgets');
    expect((await get('/users/00000000-0000-0000-0000-000000000000')).status).toBe(404);
    expect((await get('/users/not-a-uuid')).status).toBe(404);
  });

  it('filters transactions, opens one and exports CSV', async () => {
    const list = await get(`/transactions?user=${user.id}&type=EXPENSE`);
    expect(list.text).toContain('1 matching');
    expect(list.text).toContain('₹240');
    expect(list.text).not.toContain('₹15,000');
    const id = /href="\/transactions\/([0-9a-f-]{36})"/.exec(list.text)?.[1];
    expect(id).toBeDefined();

    const detail = await get(`/transactions/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.text).toContain('Spent 240 on biryani');
    expect(detail.text).toContain('Audit trail');

    const csv = await get(`/transactions.csv?user=${user.id}`);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.headers['content-disposition']).toContain('attachment');
    const lines = csv.text.trim().split('\r\n');
    expect(lines[0]).toContain('id,date,user,phone,type');
    expect(lines).toHaveLength(3);
    expect(csv.text).toContain('240.00');
  });

  it('ignores invalid filter values instead of failing', async () => {
    const res = await get('/transactions?type=NOPE&user=zzz&from=2027-13-45&page=-3');
    expect(res.status).toBe(200);
  });

  it('renders every other section', async () => {
    for (const path of [
      '/messages?direction=INBOUND',
      '/accounts',
      '/categories',
      '/budgets',
      '/recurring',
      '/goals',
      '/reports',
      '/notifications',
      '/conversations',
      `/audit?user=${user.id}`,
      '/system',
    ]) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.text, path).toContain('MoneyMate');
    }
    expect((await get('/system')).text).toContain('whatsapp-inbound');
    expect((await get('/nowhere')).status).toBe(404);
  });
});
