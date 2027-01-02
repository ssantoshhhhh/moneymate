import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { DatabaseClient } from '../../../src/config/database.js';
import { createAdminApp, csvCell } from '../../../src/modules/admin/admin.app.js';
import { AdminSessions, safeNext } from '../../../src/modules/admin/admin.auth.js';
import { widthClass } from '../../../src/modules/admin/admin.components.js';
import { transactionWhere } from '../../../src/modules/admin/admin.repository.js';
import { html, qs, raw } from '../../../src/modules/admin/html.js';
import { HealthService } from '../../../src/modules/health/health.service.js';
import { silentLogger } from '../../helpers/test-logger.js';

const PASSWORD = 'correct-horse-battery';

function buildApp() {
  return createAdminApp({
    // Auth and asset routes never reach the database.
    db: {} as DatabaseClient,
    logger: silentLogger,
    health: new HealthService([], '0.0.0'),
    password: PASSWORD,
    sessionHours: 1,
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    version: '0.0.0',
    envName: 'test',
    config: [],
  });
}

describe('AdminSessions', () => {
  it('accepts its own tokens until they expire', () => {
    let now = 1_000_000;
    const s = new AdminSessions(PASSWORD, 60_000, () => now);
    const { token } = s.issue();
    expect(s.verify(token)).toBe(true);
    now += 59_999;
    expect(s.verify(token)).toBe(true);
    now += 2;
    expect(s.verify(token)).toBe(false);
  });

  it('rejects tampered, foreign and malformed tokens', () => {
    const s = new AdminSessions(PASSWORD, 60_000);
    const other = new AdminSessions(PASSWORD, 60_000);
    const { token } = s.issue();
    const [exp, nonce, sig] = token.split('.');
    expect(s.verify(`${Number(exp) + 1_000_000}.${nonce}.${sig}`)).toBe(false);
    expect(s.verify(other.issue().token)).toBe(false);
    for (const bad of [undefined, '', 'abc', '.', `${exp}.${nonce}.`]) expect(s.verify(bad)).toBe(false);
  });

  it('checks the password exactly', () => {
    const s = new AdminSessions(PASSWORD, 60_000);
    expect(s.checkPassword(PASSWORD)).toBe(true);
    expect(s.checkPassword(`${PASSWORD} `)).toBe(false);
    expect(s.checkPassword('')).toBe(false);
  });
});

describe('admin helpers', () => {
  it('only follows same-site relative redirects', () => {
    expect(safeNext('/transactions?type=EXPENSE&page=2')).toBe('/transactions?type=EXPENSE&page=2');
    for (const bad of ['//evil.com', '/\\evil.com', 'https://evil.com', 'javascript:alert(1)', 42, undefined])
      expect(safeNext(bad)).toBe('/');
  });

  it('escapes interpolated values but not nested templates', () => {
    const name = '<script>alert("x")</script>';
    expect(html`<b>${name}</b>`.value).toBe('<b>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</b>');
    expect(html`<i>${html`<b>${'&'}</b>`}</i>`.value).toBe('<i><b>&amp;</b></i>');
    expect(html`${[raw('<br>'), 'a<b']}${null}${false}${undefined}${0}`.value).toBe('<br>a&lt;b0');
    expect(html`<a title="${"it's"}"></a>`.value).toBe('<a title="it&#39;s"></a>');
  });

  it('builds query strings without empty values', () => {
    expect(qs({ a: '1', b: '', c: undefined, d: null, page: 2 })).toBe('?a=1&page=2');
    expect(qs({})).toBe('');
  });

  it('quotes CSV cells and neutralises spreadsheet formulas', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(csvCell('+919876543210')).toBe('+919876543210');
    expect(csvCell('-2.50')).toBe('-2.50');
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell(null)).toBe('');
  });

  it('rounds bar widths to 5% steps with a visible minimum', () => {
    expect(widthClass(0, 100)).toBe('w0');
    expect(widthClass(1, 1000)).toBe('w5');
    expect(widthClass(50, 100)).toBe('w50');
    expect(widthClass(200, 100)).toBe('w100');
    expect(widthClass(5, 0)).toBe('w0');
  });

  it('hides deleted transactions unless asked', () => {
    expect(transactionWhere({ page: 1 })).toEqual({ deletedAt: null });
    expect(transactionWhere({ page: 1, deleted: 'include' })).toEqual({});
    expect(transactionWhere({ page: 1, deleted: 'only' })).toEqual({ deletedAt: { not: null } });
    expect(transactionWhere({ page: 1, from: '2027-01-01', q: 'tea' })).toMatchObject({
      transactionDate: { gte: new Date('2027-01-01T00:00:00.000Z') },
      OR: [
        { description: { contains: 'tea', mode: 'insensitive' } },
        { merchant: { contains: 'tea', mode: 'insensitive' } },
      ],
    });
  });
});

describe('admin app auth', () => {
  it('redirects every page to the sign-in form', async () => {
    const app = buildApp();
    const res = await request(app).get('/transactions?type=EXPENSE');
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/login?next=%2Ftransactions%3Ftype%3DEXPENSE');
    expect((await request(app).get('/')).headers.location).toBe('/login');
    expect((await request(app).get('/transactions.csv')).status).toBe(303);
  });

  it('serves the sign-in page and stylesheet with a strict CSP', async () => {
    const app = buildApp();
    const login = await request(app).get('/login');
    expect(login.status).toBe(200);
    expect(login.text).toContain('name="password"');
    const csp = login.headers['content-security-policy'];
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(login.headers['cache-control']).toBe('no-store');
    const css = await request(app).get('/assets/admin.css');
    expect(css.status).toBe(200);
    expect(css.headers['content-type']).toContain('text/css');
  });

  it('rejects a wrong password and signs in with the right one', async () => {
    const app = buildApp();
    const bad = await request(app).post('/login').type('form').send({ password: 'nope', next: '/users' });
    expect(bad.status).toBe(401);
    expect(bad.text).toContain('Incorrect password');
    expect(bad.headers['set-cookie']).toBeUndefined();

    const ok = await request(app).post('/login').type('form').send({ password: PASSWORD, next: '/users' });
    expect(ok.status).toBe(303);
    expect(ok.headers.location).toBe('/users');
    const cookie = String(ok.headers['set-cookie']);
    expect(cookie).toMatch(/^mm_admin=/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');

    const again = await request(app).get('/login?next=/goals').set('Cookie', cookie.split(';')[0]!);
    expect(again.status).toBe(303);
    expect(again.headers.location).toBe('/goals');
  });

  it('ignores an off-site next parameter', async () => {
    const res = await request(buildApp())
      .post('/login')
      .type('form')
      .send({ password: PASSWORD, next: '//evil.com' });
    expect(res.headers.location).toBe('/');
  });

  it('rate-limits repeated failed sign-ins', async () => {
    const app = buildApp();
    for (let i = 0; i < 10; i++) await request(app).post('/login').type('form').send({ password: 'x' });
    const res = await request(app).post('/login').type('form').send({ password: PASSWORD });
    expect(res.status).toBe(429);
  });

  it('sends a signed-in admin to the account picker before any data page', async () => {
    const app = buildApp();
    const login = await request(app).post('/login').type('form').send({ password: PASSWORD });
    const cookie = String(login.headers['set-cookie']).split(';')[0]!;
    for (const path of ['/', '/transactions', '/profile']) {
      const res = await request(app).get(path).set('Cookie', cookie);
      expect(res.status, path).toBe(303);
      expect(res.headers.location, path).toBe('/select');
    }
    // A malformed account cookie is ignored without touching the database.
    const bad = await request(app).get('/').set('Cookie', `${cookie}; mm_account=not-a-uuid`);
    expect(bad.headers.location).toBe('/select');
  });

  it('sign-out clears the cookie', async () => {
    const res = await request(buildApp()).post('/logout');
    expect(res.status).toBe(303);
    expect(String(res.headers['set-cookie'])).toMatch(/mm_admin=;/);
    expect(String(res.headers['set-cookie'])).toMatch(/mm_account=;/);
  });
});
