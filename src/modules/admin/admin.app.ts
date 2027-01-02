import { randomUUID } from 'node:crypto';
import express, {
  type ErrorRequestHandler,
  type Express,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { z } from 'zod';
import type { DatabaseClient } from '../../config/database.js';
import {
  AuditAction,
  MessageDirection,
  MessageStatus,
  MessageType,
  TransactionSource,
  TransactionType,
  UserStatus,
} from '../../generated/prisma/enums.js';
import type { Queues } from '../../jobs/queues.js';
import { isValidYmd, localDate } from '../../shared/utils/dates.js';
import type { Logger } from '../../shared/utils/logger.js';
import { toAmountString } from '../../shared/utils/money.js';
import type { HealthService } from '../health/health.service.js';
import {
  AdminSessions,
  clearSessionCookie,
  readCookie,
  requireAdmin,
  safeNext,
  SESSION_COOKIE,
  setSessionCookie,
} from './admin.auth.js';
import { crumbs, fmtDay, layout, type LayoutContext, type Scope } from './admin.components.js';
import {
  accountPickerPage,
  accountsPage,
  auditPage,
  budgetsPage,
  categoriesPage,
  conversationsPage,
  goalsPage,
  loginPage,
  notificationsPage,
  recurringPage,
  reportsPage,
  systemPage,
} from './admin.pages-more.js';
import {
  dashboardPage,
  messagesPage,
  transactionPage,
  transactionsPage,
  userPage,
  usersPage,
  type PageEnv,
} from './admin.pages.js';
import { AdminRepository, type TransactionFilter } from './admin.repository.js';
import { ADMIN_CSS } from './admin.styles.js';
import { html, type SafeHtml } from './html.js';

/**
 * Read-only admin portal. Served by the API process on its own port
 * (ADMIN_PORT, 127.0.0.1 by default) so the public webhook tunnel, which only
 * forwards PORT, never exposes it. Every page requires a signed session cookie.
 */

export interface AdminAppDeps {
  db: DatabaseClient;
  logger: Logger;
  health: HealthService;
  queues?: Queues | undefined;
  password: string;
  sessionHours: number;
  timezone: string;
  currency: string;
  version: string;
  envName: string;
  /** Non-secret settings shown on the System page. */
  config: [string, string][];
  /** Set the Secure cookie flag and HSTS (only when served over HTTPS). */
  secureCookies?: boolean;
  trustProxyHops?: number;
}

// ------------------------------------------------------------------ query schemas

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = z.string().regex(UUID).optional().catch(undefined);
const text = z
  .string()
  .trim()
  .max(120)
  .transform((s) => s || undefined)
  .optional()
  .catch(undefined);
const day = z.string().refine(isValidYmd).optional().catch(undefined);
const page = z.coerce.number().int().min(1).max(100_000).default(1).catch(1);
const oneOf = <T extends Record<string, string>>(e: T) => z.enum(e).optional().catch(undefined);

const transactionQuery = z.object({
  page,
  user: uuid,
  type: oneOf(TransactionType),
  category: uuid,
  source: oneOf(TransactionSource),
  from: day,
  to: day,
  q: text,
  deleted: z.enum(['include', 'only']).optional().catch(undefined),
});
const messageQuery = z.object({
  page,
  user: uuid,
  direction: oneOf(MessageDirection),
  status: oneOf(MessageStatus),
  type: oneOf(MessageType),
  q: text,
});
const userQuery = z.object({ page, q: text, status: oneOf(UserStatus) });
const auditQuery = z.object({
  page,
  user: uuid,
  entity: z.string().max(64).optional().catch(undefined),
  action: oneOf(AuditAction),
});
const pageQuery = z.object({ page });

function parse<T extends z.ZodType>(schema: T, req: Request): z.infer<T> {
  return schema.parse(req.query);
}

// ------------------------------------------------------------------ CSV

/**
 * RFC 4180 quoting plus a leading ' on cells a spreadsheet would run as a
 * formula. Plain signed numbers ("+919876543210", "-2.50") are left alone.
 */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s) && !/^[+-]\d[\d.]*$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const UTF8_BOM = String.fromCharCode(0xfeff);

const CSV_HEADER = [
  'id',
  'date',
  'user',
  'phone',
  'type',
  'direction',
  'amount',
  'currency',
  'category',
  'account',
  'description',
  'merchant',
  'payment_method',
  'source',
  'created_at',
  'deleted_at',
];

// ------------------------------------------------------------------ app

export const ACCOUNT_COOKIE = 'mm_account';
const ACCOUNT_COOKIE_MAX_AGE_MS = 30 * 24 * 3600 * 1000;

/** Pages that work before an account is picked. */
const UNSCOPED_PATHS = /^\/(?:select(?:\/.*)?|system)$/;

interface PageContext {
  deps: AdminAppDeps;
  repo: AdminRepository;
  cssHref: string;
}

type PageSpec = { title: string; active: string; crumbs?: SafeHtml; body: SafeHtml };

interface Renderer {
  render(res: Response, page: PageSpec, status?: number): Promise<void>;
  notFound(res: Response, what?: string): Promise<void>;
}

/** The scope resolved for this request by `resolveScope`. */
function scopeOf(res: Response): Scope {
  return (res.locals.scope as Scope | undefined) ?? null;
}

/** The selected account's id, or undefined in the all-accounts view. */
function accountId(res: Response): string | undefined {
  const s = scopeOf(res);
  return s?.kind === 'user' ? s.user.id : undefined;
}

/** Dates, timezone and currency of the selected account (portal defaults for all accounts). */
function envFor(deps: AdminAppDeps, scope: Scope): PageEnv {
  const account = scope?.kind === 'user' ? scope.user : null;
  const timezone = account?.timezone ?? deps.timezone;
  return { today: localDate(timezone), timezone, currency: account?.currency ?? deps.currency, account };
}

export function createAdminApp(deps: AdminAppDeps): Express {
  const app = express();
  const ctx: PageContext = {
    deps,
    repo: new AdminRepository(deps.db),
    cssHref: `/assets/admin.css?v=${encodeURIComponent(deps.version)}`,
  };

  app.disable('x-powered-by');
  app.set('trust proxy', deps.trustProxyHops ?? 0);
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'none'"],
          styleSrc: ["'self'"],
          imgSrc: ["'self'", 'data:'],
          formAction: ["'self'"],
          frameAncestors: ["'none'"],
          baseUri: ["'none'"],
        },
      },
      // Plain HTTP on localhost: HSTS would break it.
      strictTransportSecurity: deps.secureCookies ?? false,
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.get('/assets/admin.css', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.type('text/css').send(ADMIN_CSS);
  });

  const sessions = new AdminSessions(deps.password, deps.sessionHours * 3600 * 1000);
  registerAuth(app, ctx, sessions);
  app.use(requireAdmin(sessions));
  app.use(resolveScope(ctx));
  registerPages(app, ctx);
  app.use(errorPage(ctx));
  return app;
}

/**
 * Reads the selected account from its cookie. Until one is picked (or when it
 * was deleted) every data page redirects to the account picker.
 */
function resolveScope({ deps, repo }: PageContext): RequestHandler {
  return async (req, res, next) => {
    const raw = readCookie(req, ACCOUNT_COOKIE);
    let scope: Scope = null;
    if (raw === 'all') scope = { kind: 'all' };
    else if (raw && UUID.test(raw)) {
      const user = await repo.scopeUser(raw);
      if (user) scope = { kind: 'user', user };
      else res.clearCookie(ACCOUNT_COOKIE, { path: '/', secure: deps.secureCookies ?? false });
    }
    res.locals.scope = scope;
    if (!scope && !UNSCOPED_PATHS.test(req.path)) {
      if (req.method === 'GET') return res.redirect(303, '/select');
      res.status(409).type('text/plain').send('Select an account first');
      return;
    }
    next();
  };
}

function registerAuth(app: Express, { deps, cssHref }: PageContext, sessions: AdminSessions): void {
  const secure = deps.secureCookies ?? false;
  const loginLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    handler: (req, res) => {
      res
        .status(429)
        .type('html')
        .send(
          loginPage({
            error: 'Too many attempts. Try again in 15 minutes.',
            next: safeNext(req.body?.next),
            cssHref,
          }),
        );
    },
  });

  app.get('/login', (req, res) => {
    if (sessions.verify(readCookie(req, SESSION_COOKIE))) return res.redirect(303, safeNext(req.query.next));
    res.type('html').send(loginPage({ next: safeNext(req.query.next), cssHref }));
  });

  app.post('/login', express.urlencoded({ extended: false, limit: '4kb' }), loginLimiter, (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const next = safeNext(req.body?.next);
    if (!sessions.checkPassword(password)) {
      deps.logger.warn({ ip: req.ip }, 'admin login failed');
      res
        .status(401)
        .type('html')
        .send(loginPage({ error: 'Incorrect password.', next, cssHref }));
      return;
    }
    const { token, maxAgeMs } = sessions.issue();
    setSessionCookie(res, token, maxAgeMs, secure);
    deps.logger.info({ ip: req.ip }, 'admin login');
    res.redirect(303, next);
  });

  app.post('/logout', (_req, res) => {
    clearSessionCookie(res, secure);
    res.clearCookie(ACCOUNT_COOKIE, { path: '/', secure });
    res.redirect(303, '/login');
  });
}

function renderer({ deps, repo, cssHref }: PageContext): Renderer {
  const render: Renderer['render'] = async (res, page, status = 200) => {
    const scope = scopeOf(res);
    const ctx: LayoutContext = {
      version: deps.version,
      timezone: deps.timezone,
      env: deps.envName,
      counts: await repo.tableCounts(accountId(res)),
      cssHref,
      scope,
    };
    res.status(status).type('html').send(layout(ctx, page));
  };
  const notFound: Renderer['notFound'] = (res, what = 'Page') =>
    render(
      res,
      {
        title: 'Not found',
        active: '',
        body: html`<div class="card empty">${what} not found. <a href="/">Back to dashboard</a></div>`,
      },
      404,
    );
  return { render, notFound };
}

function registerPages(app: Express, ctx: PageContext): void {
  const r = renderer(ctx);
  registerAccountPicker(app, ctx, r);
  app.get('/', async (_req, res) => {
    const e = envFor(ctx.deps, scopeOf(res));
    const o = await ctx.repo.overview(e.today, e.currency, accountId(res));
    await r.render(res, { title: 'Dashboard', active: '/', body: dashboardPage(o, e) });
  });
  registerUserPages(app, ctx, r);
  registerTransactionPages(app, ctx, r);
  registerTablePages(app, ctx, r);
  app.use((_req, res) => r.notFound(res));
}

function registerAccountPicker(app: Express, { deps, repo }: PageContext, { render }: Renderer): void {
  const secure = deps.secureCookies ?? false;
  const remember = (res: Response, value: string) =>
    res.cookie(ACCOUNT_COOKIE, value, {
      httpOnly: true,
      sameSite: 'strict',
      secure,
      path: '/',
      maxAge: ACCOUNT_COOKIE_MAX_AGE_MS,
    });

  app.get('/select', async (req, res) => {
    const f = parse(z.object({ q: text }), req);
    const e = envFor(deps, null);
    const scope = scopeOf(res);
    const current = scope?.kind === 'user' ? { kind: 'user' as const, id: scope.user.id } : scope;
    await render(res, {
      title: 'Select account',
      active: '/select',
      body: accountPickerPage(await repo.accountCards(e.today, f.q), f, current, e),
    });
  });

  app.get('/select/all', (_req, res) => {
    remember(res, 'all');
    res.redirect(303, '/');
  });

  app.get('/select/:id', async (req, res) => {
    const user = UUID.test(req.params.id) ? await repo.scopeUser(req.params.id) : null;
    if (!user) return res.redirect(303, '/select');
    remember(res, user.id);
    res.redirect(303, '/');
  });
}

function registerUserPages(app: Express, { deps, repo }: PageContext, { render }: Renderer): void {
  app.get('/users', async (req, res) => {
    if (accountId(res)) return res.redirect(303, '/profile');
    const f = parse(userQuery, req);
    const e = envFor(deps, scopeOf(res));
    await render(res, { title: 'Users', active: '/users', body: usersPage(await repo.users(f), f, e) });
  });

  // Old per-user URLs open that account.
  app.get('/users/:id', (req, res) => res.redirect(303, `/select/${encodeURIComponent(req.params.id)}`));

  app.get('/profile', async (_req, res) => {
    const id = accountId(res);
    if (!id) return res.redirect(303, '/users');
    const e = envFor(deps, scopeOf(res));
    const d = await repo.user(id, e.today);
    if (!d) return res.redirect(303, '/select');
    await render(res, { title: 'Profile', active: '/profile', body: userPage(d, e) });
  });

  app.get('/messages', async (req, res) => {
    const f = { ...parse(messageQuery, req), ...scopedUser(res) };
    const [p, users] = await Promise.all([repo.messages(f), accountId(res) ? [] : repo.userOptions()]);
    const e = envFor(deps, scopeOf(res));
    await render(res, { title: 'Messages', active: '/messages', body: messagesPage(p, f, users, e) });
  });
}

/** Forces list filters to the selected account (the URL cannot widen it). */
function scopedUser(res: Response): { user?: string } {
  const id = accountId(res);
  return id ? { user: id } : {};
}

function registerTransactionPages(
  app: Express,
  { deps, repo }: PageContext,
  { render, notFound }: Renderer,
): void {
  app.get('/transactions', async (req, res) => {
    const f: TransactionFilter = { ...parse(transactionQuery, req), ...scopedUser(res) };
    const [p, users, categories] = await Promise.all([
      repo.transactions(f),
      accountId(res) ? [] : repo.userOptions(),
      repo.categoryOptions(accountId(res)),
    ]);
    await render(res, {
      title: 'Transactions',
      active: '/transactions',
      body: transactionsPage(p, f, { users, categories }, envFor(deps, scopeOf(res))),
    });
  });

  app.get('/transactions.csv', async (req, res) => {
    const rows = await repo.transactionsForExport({ ...parse(transactionQuery, req), ...scopedUser(res) });
    const lines = rows.map((t) =>
      [
        t.id,
        fmtDay(t.transactionDate),
        t.user.fullName,
        t.user.phoneNumber,
        t.type,
        t.transferDirection,
        toAmountString(t.amount.toString()),
        t.currency,
        t.category?.name,
        t.account?.name,
        t.description,
        t.merchant,
        t.paymentMethod,
        t.source,
        t.createdAt.toISOString(),
        t.deletedAt?.toISOString(),
      ]
        .map(csvCell)
        .join(','),
    );
    const scope = scopeOf(res);
    const who = scope?.kind === 'user' ? scope.user.phoneNumber.replace(/\D/g, '') : 'all';
    // Leading BOM so Excel opens UTF-8 (₹, names) correctly.
    res
      .type('text/csv; charset=utf-8')
      .attachment(`moneymate-${who}-transactions-${envFor(deps, scope).today}.csv`)
      .send(`${UTF8_BOM}${[CSV_HEADER.join(','), ...lines].join('\r\n')}\r\n`);
  });

  app.get('/transactions/:id', async (req, res) => {
    const t = UUID.test(req.params.id) ? await repo.transaction(req.params.id) : null;
    const id = accountId(res);
    // A transaction of another account is not visible while one account is selected.
    if (!t || (id && t.userId !== id)) return notFound(res, 'Transaction');
    const audit = await repo.auditFor(t.id);
    await render(res, {
      title: 'Transaction',
      active: '/transactions',
      crumbs: crumbs(['Transactions', '/transactions'], t.id.slice(0, 8)),
      body: transactionPage(t, audit, envFor(deps, scopeOf(res))),
    });
  });
}

function registerTablePages(app: Express, { repo, deps }: PageContext, { render }: Renderer): void {
  const pageOf = (req: Request) => parse(pageQuery, req).page;
  type Body = (req: Request, e: PageEnv, id: string | undefined) => Promise<SafeHtml>;
  const simple: [string, string, Body][] = [
    [
      '/accounts',
      'Money accounts',
      async (req, e, id) => accountsPage(await repo.accounts(pageOf(req), id), e),
    ],
    ['/categories', 'Categories', async (_req, e, id) => categoriesPage(await repo.categories(id), e)],
    ['/budgets', 'Budgets', async (req, e, id) => budgetsPage(await repo.budgets(pageOf(req), id), e)],
    [
      '/recurring',
      'Recurring',
      async (req, e, id) => recurringPage(await repo.recurring(pageOf(req), id), e),
    ],
    ['/goals', 'Savings goals', async (req, e, id) => goalsPage(await repo.goals(pageOf(req), id), e)],
    ['/reports', 'Reports', async (req, e, id) => reportsPage(await repo.reports(pageOf(req), id), e)],
    [
      '/notifications',
      'Notifications',
      async (req, e, id) => notificationsPage(await repo.notifications(pageOf(req), id), e),
    ],
    [
      '/conversations',
      'Conversations',
      async (_req, e, id) => conversationsPage(await repo.conversations(id), e),
    ],
  ];
  for (const [path, title, body] of simple) {
    const handler: RequestHandler = async (req, res) => {
      const e = envFor(deps, scopeOf(res));
      await render(res, { title, active: path, body: await body(req, e, accountId(res)) });
    };
    app.get(path, handler);
  }

  app.get('/audit', async (req, res) => {
    const f = { ...parse(auditQuery, req), ...scopedUser(res) };
    const [p, entities] = await Promise.all([repo.audit(f), repo.auditEntityTypes(accountId(res))]);
    const e = envFor(deps, scopeOf(res));
    await render(res, { title: 'Audit log', active: '/audit', body: auditPage(p, f, entities, e) });
  });

  app.get('/system', async (_req, res) => {
    const [readiness, queues, tables] = await Promise.all([
      deps.health.readiness(),
      queueCounts(deps.queues),
      repo.tableCounts(),
    ]);
    await render(res, {
      title: 'System',
      active: '/system',
      body: systemPage({
        readiness,
        queues,
        tables,
        config: deps.config,
        uptimeSeconds: deps.health.liveness().uptimeSeconds,
      }),
    });
  });
}

function errorPage({ deps, cssHref }: PageContext): ErrorRequestHandler {
  return (err, _req, res, next) => {
    if (res.headersSent) return next(err);
    const id = randomUUID().slice(0, 8);
    deps.logger.error({ err, errorId: id }, 'admin page failed');
    res
      .status(500)
      .type('html')
      .send(
        html`<!doctype html>
          <html lang="en">
            <head>
              <meta charset="utf-8" />
              <title>Error · MoneyMate Admin</title>
              <link rel="stylesheet" href="${cssHref}" />
            </head>
            <body>
              <div class="login-page">
                <div class="login-card">
                  <h1>Something went wrong</h1>
                  <p>The error was logged (id ${id}).</p>
                  <a class="btn primary" href="/">Back to dashboard</a>
                </div>
              </div>
            </body>
          </html>`.value,
      );
  };
}

const QUEUE_STATS_TIMEOUT_MS = 2000;

/** Job counts per queue, or null when Redis does not answer in time. */
async function queueCounts(queues: Queues | undefined) {
  if (!queues) return null;
  const list = [queues.inbound, queues.outbound, queues.status, queues.reports, queues.scheduler];
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      Promise.all(
        list.map(async (q) => ({
          name: q.name,
          counts: await q.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed'),
        })),
      ),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), QUEUE_STATS_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
